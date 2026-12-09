const cssEscape = /\\(?:([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\n\f\r])|(.))/gi;
function unescapeCss(value) {
  return value.replace(cssEscape, (_, hex, newline, character) => {
    if (!hex) return newline ? '' : character;
    const point = parseInt(hex, 16);
    return String.fromCodePoint(point && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? point : 0xfffd);
  });
}

// Read URL tokens and string URLs from imports and image alternatives.
// Quoted declaration values and comments outside those contexts are inert.
export function* cssReferences(css) {
  const tokens = [...css.matchAll(/\/\*[\s\S]*?\*\/|(?<string>"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(?<word>(?:[-\w\u0080-\uFFFF]|\\(?:[0-9a-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\r\n\f]))+)|(?<space>\s+)|(?<punctuation>[\s\S])/gi)]
    .filter(token => !token.groups.space && !token[0].startsWith('/*'));
  const functions = [];
  let importing = false;
  for (let index = 0; index < tokens.length; index++) {
    const {word, string, punctuation} = tokens[index].groups;
    const identifier = word && unescapeCss(word).toLowerCase();
    if (punctuation === '@' && unescapeCss(tokens[index + 1]?.groups.word ?? '').toLowerCase() === 'import') {
      importing = true;
      index++;
    } else if (identifier && tokens[index + 1]?.[0] === '(') {
      index++;
      if (identifier === 'url' || identifier === 'src') {
        const parts = [];
        while (tokens[++index] && tokens[index][0] !== ')') parts.push(tokens[index][0]);
        const value = parts.join('');
        yield {url:unescapeCss(/^["']/.test(value) ? value.slice(1,-1) : value), stylesheet:importing};
        importing = false;
      } else {
        importing = false;
        functions.push(identifier);
      }
    } else if (string) {
      if (importing || ['image-set','-webkit-image-set','image'].includes(functions.at(-1))) {
        yield {url:unescapeCss(string.slice(1,-1)), stylesheet:importing};
      }
      importing = false;
    } else {
      if (punctuation === '(') functions.push(null);
      if (punctuation === ')') functions.pop();
      importing = false;
    }
  }
}
