// Small helper to throw errors that carry an HTTP status code.
// Express 5 forwards rejected promises from async handlers to the error
// middleware automatically, so controllers can simply `throw httpError(...)`.
//
// The message is written for the person using the store or the dashboard, so it is sent
// with every status but 500: a 502/503/504 means another service failed (a website, a
// payment or translation service) and the message says which and why. A 500 stays
// "Server error" (server.js): a fault of this server is never detailed to the client.
// err.detail (optional): more for the server log only, e.g. the network error's code.
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  if (status !== 500) err.expose = true;
  return err;
}

module.exports = httpError;
