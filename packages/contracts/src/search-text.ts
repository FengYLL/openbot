const PLAIN_LETTERS = new Map([
  ["ł", "l"],
  ["ø", "o"],
  ["đ", "d"],
  ["ð", "d"],
  ["ħ", "h"],
  ["ı", "i"],
  ["ß", "ss"],
  ["æ", "ae"],
  ["œ", "oe"],
  ["þ", "th"],
  ["ς", "σ"],
]);

export function plainSearchLetters(lowered: string): string {
  return lowered.replace(/[łøđðħıßæœþς]/gu, (letter) => PLAIN_LETTERS.get(letter) ?? letter);
}

function foldLatinLetter(letter: string): string {
  const base = plainSearchLetters(letter.normalize("NFD").charAt(0));
  return /^[a-zσ]/u.test(base) ? base : letter;
}

export function foldSearchText(text: string): string {
  return text
    .normalize("NFC")
    .toLocaleLowerCase()
    .replace(/[\u00df-\u024f\u1e00-\u1eff]\p{M}*|[a-z]\p{M}+|ς/gu, foldLatinLetter);
}
