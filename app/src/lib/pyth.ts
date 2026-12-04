/** Parse a Pyth PriceUpdateV2 account (same layout the on-chain `settle` reads). */
export function parsePriceUpdate(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8 + 32; // discriminator + write authority
  const level = data[o];
  o += level === 0 ? 2 : 1; // Partial { num_signatures } | Full
  const feedId = Array.from(data.subarray(o, o + 32), (b) => b.toString(16).padStart(2, "0")).join("");
  o += 32;
  const price = view.getBigInt64(o, true);
  const conf = view.getBigUint64(o + 8, true);
  const expo = view.getInt32(o + 16, true);
  const publishTime = Number(view.getBigInt64(o + 20, true));
  return {
    verified: level === 1,
    feedId,
    price: Number(price) * 10 ** expo,
    conf: Number(conf) * 10 ** expo,
    publishTime,
  };
}
