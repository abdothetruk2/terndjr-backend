// Test only (scripts/payments-test.js): a fake mail server on this machine that keeps every
// message it is given, so the order emails can be checked without sending anything.
//
//   const smtp = await startMockSmtp({ user, pass, tls: { key, cert }, implicitTls, auth: ["PLAIN", "LOGIN"] });
//   smtp.port, smtp.messages (newest last), smtp.close()
//
// implicitTls: encrypted from the start (like port 465); otherwise plain with STARTTLS
// offered when tls is given (like port 587).
//
// It speaks enough SMTP for utils/mail/smtp.js: EHLO, STARTTLS (when tls is given), AUTH PLAIN
// and AUTH LOGIN, MAIL FROM, RCPT TO, DATA, RSET, NOOP, QUIT. readMessage() decodes a message
// (RFC 2047 subject, base64 text and HTML parts).
const net = require("net");
const tls = require("tls");

function startMockSmtp({ user = "", pass = "", tls: tlsOptions = null, implicitTls = false, auth = ["PLAIN", "LOGIN"] } = {}) {
  const messages = [];
  const sockets = new Set();
  const server = net.createServer((raw) => {
    let socket = raw;
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    raw.on("error", () => {});
    const session = { secure: false, authUser: null, from: null, rcpt: [], data: null, loginStep: null, loginUser: "" };
    let buffer = "";
    const reply = (line) => socket.write(`${line}\r\n`);
    const reset = () => { session.from = null; session.rcpt = []; session.data = null; };

    const handle = (line) => {
      if (session.data !== null) {
        if (line === ".") {
          messages.push({ from: session.from, to: session.rcpt.slice(), data: session.data.join("\r\n"), authUser: session.authUser, secure: session.secure, at: new Date() });
          reset();
          return reply("250 2.0.0 Ok: queued");
        }
        session.data.push(line.startsWith("..") ? line.slice(1) : line);
        return undefined;
      }
      if (session.loginStep === "user") {
        session.loginUser = Buffer.from(line, "base64").toString("utf8");
        session.loginStep = "pass";
        return reply(`334 ${Buffer.from("Password:").toString("base64")}`);
      }
      if (session.loginStep === "pass") {
        session.loginStep = null;
        const ok = session.loginUser === user && Buffer.from(line, "base64").toString("utf8") === pass;
        if (ok) session.authUser = user;
        return reply(ok ? "235 2.7.0 Authentication successful" : "535 5.7.8 Authentication failed");
      }
      const [verb, ...rest] = line.split(" ");
      const arg = rest.join(" ");
      switch (verb.toUpperCase()) {
        case "EHLO":
        case "HELO": {
          const lines = ["mock.smtp.test"];
          if (tlsOptions && !session.secure) lines.push("STARTTLS");
          if (auth.length) lines.push(`AUTH ${auth.join(" ")}`);
          lines.push("8BITMIME");
          return lines.forEach((text, i) => reply(`250${i === lines.length - 1 ? " " : "-"}${text}`));
        }
        case "STARTTLS": {
          if (!tlsOptions || session.secure) return reply("454 4.7.0 TLS not available");
          reply("220 2.0.0 Ready to start TLS");
          raw.removeAllListeners("data");
          const secure = new tls.TLSSocket(raw, { isServer: true, key: tlsOptions.key, cert: tlsOptions.cert });
          secure.on("error", () => {});
          secure.on("data", onData);
          socket = secure;
          session.secure = true;
          session.authUser = null;
          buffer = "";
          return reset();
        }
        case "AUTH": {
          const [method, initial] = arg.split(" ");
          if (!auth.includes(String(method).toUpperCase())) return reply("504 5.5.4 Unrecognized authentication type");
          if (String(method).toUpperCase() === "PLAIN") {
            const [, name, password] = Buffer.from(initial || "", "base64").toString("utf8").split("\0");
            const ok = name === user && password === pass;
            if (ok) session.authUser = user;
            return reply(ok ? "235 2.7.0 Authentication successful" : "535 5.7.8 Authentication failed");
          }
          session.loginStep = "user";
          return reply(`334 ${Buffer.from("Username:").toString("base64")}`);
        }
        case "MAIL":
          if (user && !session.authUser) return reply("530 5.7.0 Authentication required");
          session.from = (arg.match(/<([^>]*)>/) || [])[1] ?? null;
          return reply("250 2.1.0 Ok");
        case "RCPT":
          if (session.from === null) return reply("503 5.5.1 MAIL first");
          session.rcpt.push((arg.match(/<([^>]*)>/) || [])[1] || "");
          return reply("250 2.1.5 Ok");
        case "DATA":
          if (!session.rcpt.length) return reply("503 5.5.1 RCPT first");
          session.data = [];
          return reply("354 End data with <CR><LF>.<CR><LF>");
        case "RSET":
          reset();
          return reply("250 2.0.0 Ok");
        case "NOOP":
          return reply("250 2.0.0 Ok");
        case "QUIT":
          reply("221 2.0.0 Bye");
          return socket.end();
        default:
          return reply("502 5.5.2 Command not recognized");
      }
    };
    function onData(chunk) {
      buffer += chunk.toString("utf8");
      let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        handle(line);
      }
    }
    if (implicitTls && tlsOptions) {
      const secure = new tls.TLSSocket(raw, { isServer: true, key: tlsOptions.key, cert: tlsOptions.cert });
      secure.on("error", () => {});
      secure.on("data", onData);
      socket = secure;
      session.secure = true;
      secure.once("secure", () => reply("220 mock.smtp.test ESMTP ready"));
    } else {
      raw.on("data", onData);
      reply("220 mock.smtp.test ESMTP ready");
    }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({
      port: server.address().port,
      messages,
      close: () => new Promise((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
      }),
    }));
  });
}

// ----- reading a message -----

const decodeWords = (value) => value.replace(/\r\n[ \t]/g, " ").replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/gi, (_, b64) => Buffer.from(b64, "base64").toString("utf8")).trim();

function headersOf(block) {
  const headers = {};
  for (const line of block.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const at = line.indexOf(":");
    if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return headers;
}

// { headers, subject, from, to, replyTo, text, html }
function readMessage(data) {
  const split = data.indexOf("\r\n\r\n");
  const headers = headersOf(data.slice(0, split));
  const body = data.slice(split + 4);
  const boundary = (headers["content-type"]?.match(/boundary="([^"]+)"/) || [])[1];
  const parts = { text: "", html: "" };
  if (boundary) {
    for (const part of body.split(`--${boundary}`)) {
      const at = part.indexOf("\r\n\r\n");
      if (at < 0) continue;
      const h = headersOf(part.slice(0, at).replace(/^\r\n/, ""));
      const content = part.slice(at + 4).trim();
      const text = /base64/i.test(h["content-transfer-encoding"] || "") ? Buffer.from(content.replace(/\s+/g, ""), "base64").toString("utf8") : content;
      if (/text\/plain/i.test(h["content-type"] || "")) parts.text = text;
      if (/text\/html/i.test(h["content-type"] || "")) parts.html = text;
    }
  }
  return {
    headers,
    subject: decodeWords(headers.subject || ""),
    from: decodeWords(headers.from || ""),
    to: headers.to || "",
    replyTo: headers["reply-to"] || "",
    ...parts,
  };
}

module.exports = { startMockSmtp, readMessage };
