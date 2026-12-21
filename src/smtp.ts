/**
 * A small email sender for the Morning Brief: Gmail SMTP over TLS (smtp.gmail.com:465) with an app password.
 * No extra package: the SMTP conversation is a few commands, each answered by a reply code.
 */
import { connect, type TLSSocket } from "node:tls";

/** One email to send. */
export interface Mail {
	user: string;
	appPassword: string;
	to: string;
	subject: string;
	html: string;
	/** A plain-text copy; with it the message has a text part and an HTML part. */
	text?: string;
}

/** One line for a mail header or command: no CR or LF, so a value cannot add a header or a command. */
export function oneLine(s: string): string {
	return s.replaceAll("\r", " ").replaceAll("\n", " ");
}

/** Base64 of a UTF-8 text in lines of 76 characters, so no body line starts with a dot. */
function base64Lines(s: string): string[] {
	const b64 = Buffer.from(s, "utf8").toString("base64");
	const lines: string[] = [];
	for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
	return lines;
}

/** One MIME part: its type, then its body in base64 lines. */
function mimePart(type: string, body: string): string[] {
	return [`Content-Type: ${type}; charset=utf-8`, "Content-Transfer-Encoding: base64", "", ...base64Lines(body)];
}

/** The message: UTF-8 subject; the HTML body, or with a text copy a multipart/alternative message (text part first, HTML last). */
export function mimeMessage(mail: Mail): string {
	const boundary = "nighttrace-alt";
	const body = mail.text === undefined
		? mimePart("text/html", mail.html)
		: [`Content-Type: multipart/alternative; boundary="${boundary}"`, "", `--${boundary}`, ...mimePart("text/plain", mail.text), `--${boundary}`, ...mimePart("text/html", mail.html), `--${boundary}--`];
	return [
		`From: NightTrace <${oneLine(mail.user)}>`,
		`To: ${oneLine(mail.to)}`,
		`Subject: =?UTF-8?B?${Buffer.from(oneLine(mail.subject), "utf8").toString("base64")}?=`,
		"MIME-Version: 1.0",
		...body,
	].join("\r\n");
}

/** Reads SMTP replies from the socket: "250-..." lines continue a reply, "250 ..." ends it. */
class SmtpReplies {
	private buffer = "";
	private lines: string[] = [];
	private readonly ready: string[] = [];
	private waiting?: { resolve: (reply: string) => void; reject: (e: Error) => void };
	private error?: Error;

	constructor(socket: TLSSocket) {
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => this.take(chunk));
		socket.on("error", (e: Error) => this.fail(e));
		socket.on("close", () => this.fail(new Error("the SMTP connection closed")));
	}

	private take(chunk: string): void {
		this.buffer += chunk;
		let nl = this.buffer.indexOf("\r\n");
		while (nl !== -1) {
			const line = this.buffer.slice(0, nl);
			this.buffer = this.buffer.slice(nl + 2);
			this.lines.push(line);
			if (line.length < 4 || line[3] !== "-") this.finish();
			nl = this.buffer.indexOf("\r\n");
		}
	}

	private finish(): void {
		const reply = this.lines.join("\n");
		this.lines = [];
		const w = this.waiting;
		this.waiting = undefined;
		if (w) w.resolve(reply);
		else this.ready.push(reply);
	}

	private fail(e: Error): void {
		this.error ??= e;
		const w = this.waiting;
		this.waiting = undefined;
		if (w) w.reject(e);
	}

	/** The next reply; it must start with the expected code. */
	async expect(code: string): Promise<string> {
		const reply = this.ready.shift() ?? await new Promise<string>((resolve, reject) => {
			if (this.error) reject(this.error);
			else this.waiting = { resolve, reject };
		});
		if (!reply.startsWith(code)) throw new Error(`SMTP: expected ${code}, got: ${reply.split("\n").pop()}`);
		return reply;
	}
}

/** Send one email through Gmail with an app password. Throws on any SMTP error or after the timeout. */
export async function sendGmail(mail: Mail, timeoutMs = 30_000): Promise<void> {
	const socket = connect({ host: "smtp.gmail.com", port: 465, servername: "smtp.gmail.com" });
	socket.setTimeout(timeoutMs, () => socket.destroy(new Error("the SMTP server did not answer in time")));
	const replies = new SmtpReplies(socket);
	const send = async (command: string, code: string) => {
		socket.write(command + "\r\n");
		return replies.expect(code);
	};
	try {
		await replies.expect("220");
		await send("EHLO nighttrace", "250");
		await send("AUTH PLAIN " + Buffer.from(`\0${mail.user}\0${mail.appPassword}`, "utf8").toString("base64"), "235");
		await send(`MAIL FROM:<${oneLine(mail.user)}>`, "250");
		for (const to of mail.to.split(",").map((t) => t.trim()).filter(Boolean)) {
			await send(`RCPT TO:<${oneLine(to)}>`, "250");
		}
		await send("DATA", "354");
		await send(mimeMessage(mail) + "\r\n.", "250");
		await send("QUIT", "221");
	} finally {
		socket.end();
	}
}