// Gift options of a cart or order line: { isGift, giftWrap, giftMessage }.
// The same rules as the server (controllers/orderController.js cleanGift), so a cart
// line and the server's order line always match.
export const GIFT_MESSAGE_MAX = 200;
export const NOT_A_GIFT = Object.freeze({ isGift: false, giftWrap: false, giftMessage: '' });

// Control characters (line breaks are kept) and direction overrides
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARACTERS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/g;

// Trimmed, line breaks kept (at most one empty line in a row), hidden characters removed
export function cleanGiftMessage(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(HIDDEN_CHARACTERS, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, GIFT_MESSAGE_MAX);
}

// Not a gift (also lines saved before gift options existed): no wrapping, no message
export function cleanGift(value) {
  if (!value || value.isGift !== true) return NOT_A_GIFT;
  return { isGift: true, giftWrap: value.giftWrap === true, giftMessage: cleanGiftMessage(value.giftMessage) };
}

// The same product with other gift options is a cart line of its own
export function lineKey(id, gift) {
  const { isGift, giftWrap, giftMessage } = cleanGift(gift);
  return isGift ? `${id}|gift|${giftWrap ? 1 : 0}|${giftMessage}` : String(id);
}

// What an order request sends for a line (nothing extra for a plain line)
export function giftFields(gift) {
  const clean = cleanGift(gift);
  return clean.isGift ? clean : {};
}
