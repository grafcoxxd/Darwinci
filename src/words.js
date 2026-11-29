function wordKey(value) {
  return String(value).normalize("NFKD").toLocaleLowerCase("de").replaceAll("ß", "ss").replace(/[^\p{L}\p{N}]/gu, "");
}

module.exports = { wordKey };
