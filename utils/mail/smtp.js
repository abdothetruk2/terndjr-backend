// A small SMTP client on Node's own net and tls modules (no extra package): enough to hand an
// email to the store's mail server, e.g. smtp.hostinger.com, smtp.ionos.de, smtp.strato.de or
// smtp.gmail.com.
//
//   Port 465: encrypted from the start (SSL/TLS).
//   Other ports (587, 25, 2525): plain at first, then STARTTLS. A server without STARTTLS is
//   refused, so the password never travels unencrypted (except to this machine itself:
//   localhost, 127.0.0.1, for local relays and the tests).
//
// buildMime() writes the message: UTF-8 text and HTML versions (multipart/alternative).
const net = require("net");
const tls = require("tls");
const crypto = require("crypto");

class SmtpError extends Error {
  constructor(message, reply = null) {
    super(message);
    this.name = "SmtpError";
    this.reply = reply;
  }
}

const isLocal = (host) => /^(localhost|127(\.\d{1,3}){3}|::1)$/i.test(String(host));

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new SmtpError(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Reads the server's replies ("250-…" lines continue a reply, "250 …" ends it)
function replies(socket) {
  let buffer = "";
  let lines = [];
  const ready = [];
  const waiting = [];
  let failure = null;
  const onData = (chunk) => {
    buffer += chunk.toString("utf8");
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, "");
      buffer = buffer.slice(end + 1);
      lines.push(line);
      if (/^\d{3}-/.test(line)) continue;
      const reply = { code: Number(line.slice(0, 3)) || 0, text: lines.map((l) => l.slice(4)).join("\n") };
      lines = [];
      const next = waiting.shift();
      if (next) next.resolve(reply);
      else ready.push(reply);
    }
  };
  const onEnd = (err) => {
    failure = failure || (err ? new SmtpError(`Mail server connection failed: ${err.message}`) : new SmtpError("The mail server closed the connection"));
    for (const next of waiting.splice(0)) next.reject(failure);
  };
  const onClose = () => onEnd();
  socket.on("data", onData);
  socket.on("error", onEnd);
  socket.on("close", onClose);
  return {
    next() {
      if (ready.length) return Promise.resolve(ready.shift());
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    },
    // Before STARTTLS hands the socket to TLS
    detach() {
      socket.removeListener("data", onData);
      socket.removeListener("error", onEnd);
      socket.removeListener("close", onClose);
    },
  };
}

function open(host, port, secure, timeout) {
  return new Promise((resolve, reject) => {
    const options = { host, port, ...(secure && !net.isIP(host) ? { servername: host } : {}) };
    const socket = secure ? tls.connect(options) : net.connect(options);
    const fail = (message) => { clearTimeout(timer); socket.destroy(); reject(new SmtpError(message)); };
    const timer = setTimeout(() => fail(`Could not reach the mail server ${host}:${port}`), timeout);
    const onError = (err) => fail(/CERT|SELF_SIGNED|ERR_TLS|ERR_SSL/i.test(String(err.code))
      ? `The mail server's certificate was refused (${err.code}): check the server name, e.g. smtp.hostinger.com`
      : `Could not reach the mail server ${host}:${port} (${err.code || err.message})`);
    socket.once("error", onError);
    socket.once(secure ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      socket.removeListener("error", onError); // replies() listens from here on
      resolve(socket);
    });
  });
}

function startTls(socket, host, timeout) {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, ...(net.isIP(host) ? {} : { servername: host }) });
    const timer = setTimeout(() => { secure.destroy(); reject(new SmtpError("The encrypted connection (STARTTLS) did not start")); }, timeout);
    secure.once("secureConnect", () => { clearTimeout(timer); resolve(secure); });
    secure.once("error", (err) => { clearTimeout(timer); reject(new SmtpError(`The encrypted connection (STARTTLS) failed: ${err.message}`)); });
  });
}

// Hands one message to the server. recipients: the addresses for RCPT TO.
// secure: encrypted from the start (default: on port 465 only).
async function sendSmtp({ host, port = 465, secure, user = "", pass = "", envelopeFrom, recipients, message, timeout = 20000, clientName = "localhost" }) {
  port = Number(port) || 465;
  const implicitTls = secure ?? port === 465;
  let socket = await open(host, port, implicitTls, timeout);
  let io = replies(socket);
  const say = async (line, ok, step) => {
    if (line !== null) socket.write(`${line}\r\n`);
    const reply = await withTimeout(io.next(), timeout, `The mail server did not answer (${step})`);
    if (!ok.includes(reply.code)) throw new SmtpError(`${step}: the mail server answered ${reply.code} ${reply.text}`.trim(), reply);
    return reply;
  };
  try {
    await say(null, [220], "greeting");
    let hello = await say(`EHLO ${clientName}`, [250], "EHLO");
    if (!implicitTls) {
      if (/^STARTTLS\b/im.test(hello.text)) {
        await say("STARTTLS", [220], "STARTTLS");
        io.detach();
        socket = await startTls(socket, host, timeout);
        io = replies(socket);
        hello = await say(`EHLO ${clientName}`, [250], "EHLO");
      } else if (!isLocal(host)) {
        throw new SmtpError("The mail server offers no encrypted connection (STARTTLS): use port 465 or 587");
      }
    }
    if (user) {
      const methods = (hello.text.match(/^AUTH[ =](.*)$/im) || [])[1] || "";
      if (/\bLOGIN\b/i.test(methods) && !/\bPLAIN\b/i.test(methods)) {
        await say("AUTH LOGIN", [334], "sign-in");
        await say(Buffer.from(user).toString("base64"), [334], "sign-in");
        await say(Buffer.from(pass).toString("base64"), [235], "sign-in (user name or password wrong?)");
      } else {
        await say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString("base64")}`, [235], "sign-in (user name or password wrong?)");
      }
    }
    await say(`MAIL FROM:<${envelopeFrom}>`, [250], "sender");
    for (const rcpt of recipients) await say(`RCPT TO:<${rcpt}>`, [250, 251], "recipient");
    await say("DATA", [354], "DATA");
    // Lines that start with a dot get a second one (the message ends with a lone ".")
    const data = message.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    await say(`${data}\r\n.`, [250], "message");
    await say("QUIT", [221], "QUIT").catch(() => {});
  } finally {
    socket.destroy();
  }
}

// ----- the message -----

const oneLine = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();
const ascii = (value) => /^[\x20-\x7e]*$/.test(value);

// Header text outside ASCII as RFC 2047 encoded words (at most 75 characters each)
function encodeWords(value) {
  const text = oneLine(value);
  if (ascii(text)) return text;
  const parts = [];
  let part = "";
  for (const ch of text) {
    if (Buffer.byteLength(part + ch) > 45) { parts.push(part); part = ""; }
    part += ch;
  }
  if (part) parts.push(part);
  return parts.map((p) => `=?UTF-8?B?${Buffer.from(p).toString("base64")}?=`).join("\r\n ");
}

function mailbox(address, name) {
  const email = oneLine(address);
  const label = oneLine(name);
  if (!label) return email;
  return ascii(label) ? `"${label.replace(/["\\]/g, "")}" <${email}>` : `${encodeWords(label)} <${email}>`;
}

const base64Lines = (text) => Buffer.from(String(text), "utf8").toString("base64").replace(/.{76}(?=.)/g, "$&\r\n");

function buildMime({ from, fromName, to, replyTo, subject, text, html }) {
  const boundary = `=_tj_${crypto.randomBytes(12).toString("hex")}`;
  const domain = oneLine(from).split("@")[1] || "localhost";
  return [
    `From: ${mailbox(from, fromName)}`,
    `To: ${[].concat(to).map((address) => mailbox(address)).join(", ")}`,
    replyTo ? `Reply-To: ${mailbox(replyTo)}` : null,
    `Subject: ${encodeWords(subject)}`,
    `Date: ${new Date().toUTCString().replace(/GMT$/, "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(text),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(html),
    `--${boundary}--`,
    "",
  ].filter((line) => line !== null).join("\r\n");
}

module.exports = { sendSmtp, buildMime, SmtpError, isLocal };
