// The "sell by voice" parser (lib/sell-voice.js). 46 phrasings: the ones that must create a listing, and the
// ones that must NOT. The negatives are the point -- a live seller says "it cost me five dollars" all show long,
// and an auction opened by mistake has to be cancelled in front of an audience.
const { parseSellPhrase, wordsToNumber } = require('../lib/sell-voice');

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

/** [said, expected title, expected cents] */
const STARTS = [
  ['Tiger, starting at one dollar', 'Tiger', 100],
  ['Tiger, starting at a dollar', 'Tiger', 100],
  ['Tiger, starting at $1', 'Tiger', 100],
  ['Tiger starting at 1', 'Tiger', 100],
  ['Signed vinyl, starting at five bucks', 'Signed vinyl', 500],
  ['Signed vinyl, starting at five dollars', 'Signed vinyl', 500],
  ['Signed vinyl, starting at $5', 'Signed vinyl', 500],
  ['Signed vinyl, starting at $5.50', 'Signed vinyl', 550],
  ['Signed vinyl, starting at 5 dollars', 'Signed vinyl', 500],
  ['Vintage denim jacket, we will start at twenty bucks', 'Vintage denim jacket', 2000],
  ["Vintage denim jacket, we'll start at twenty bucks", 'Vintage denim jacket', 2000],
  ["Let's start the bidding at ten dollars for the denim jacket", 'the denim jacket', 1000],
  ['Next up, a tiger plush, starting at two dollars', 'a tiger plush', 200],
  ['Okay, tiger plush, starting at two dollars', 'tiger plush', 200],
  ['Alright everyone, tiger plush, starting at two dollars', 'tiger plush', 200],
  ['This is a rare pressing, opening bid is fifteen dollars', 'a rare pressing', 1500],
  ['Rare pressing, opening bid fifteen', 'Rare pressing', 1500],
  ['Rare pressing, first bid is twenty five dollars', 'Rare pressing', 2500],
  ['Comic book, bidding starts at thirty bucks', 'Comic book', 3000],
  ['Comic book, start the bidding at thirty bucks', 'Comic book', 3000],
  ['Gold chain, starting from fifty dollars', 'Gold chain', 5000],
  ['Gold chain, starting at one hundred dollars', 'Gold chain', 10000],
  ['Gold chain, starting at a hundred bucks', 'Gold chain', 10000],
  ['Sneakers, starting at ninety nine dollars', 'Sneakers', 9900],
  ['Sneakers, starting at $99.99', 'Sneakers', 9999],
  ['Trading card, starting at forty five bucks', 'Trading card', 4500],
  ['Trading card, starting at fourty five bucks', 'Trading card', 4500],
  ['Poster, I will start at three dollars', 'Poster', 300],
  ['Poster, starting us at three dollars', 'Poster', 300],
];

const NOT_STARTS = [
  // "two fifty" is $2.50 to one host and $250 to another. Declining and letting them repeat themselves beats
  // opening an auction at a hundredth of the intended price.
  "Here's the tiger plush, starting at two fifty",
  'it cost me five dollars',
  'It cost me five dollars, honestly',
  'I paid fifty bucks for this',
  'These retail for fifty bucks',
  'It retailed at ninety nine dollars',
  'This is worth about a hundred dollars',
  'The last one sold for twenty bucks',
  'It sells for thirty dollars online',
  'That went for five hundred last week',
  'MSRP is forty dollars',
  'It was twenty dollars, now look at it',
  'Normally fifty bucks',
  'Instead of a hundred dollars',
  'Tiger plush',
  'Starting the show in five minutes',
  'We start in five minutes everyone',
  'Thanks for the five dollar tip',
  'I have five of these',
  'Starting at the top of the hour',
  'starting at five dollars',           // a price with no item
  "I'd normally start this at fifty, but it cost me more",
];

let n = 0;
for (const [said, title, cents] of STARTS) {
  const got = parseSellPhrase(said);
  check(`starts: ${said}`, !!got && got.title === title && got.cents === cents, got ? `${got.title} / ${got.cents}` : 'did not fire');
  n++;
}
for (const said of NOT_STARTS) {
  const got = parseSellPhrase(said);
  check(`does not start: ${said}`, got === null, got ? JSON.stringify(got) : '');
  n++;
}

check('number words', wordsToNumber('twenty five') === 25 && wordsToNumber('a') === 1 && wordsToNumber('one hundred') === 100 && wordsToNumber('banana') === null);
check('an absurd price is refused', parseSellPhrase('Item, starting at a thousand thousand dollars') === null);
check('an empty line is refused', parseSellPhrase('') === null && parseSellPhrase(null) === null);
check('a long ramble is refused', parseSellPhrase('x'.repeat(500)) === null);
check(`${n} phrasings covered`, n >= 40, String(n));

console.log(ok ? '\nsell-voice: all checks passed' : '\nFAIL sell-voice');
process.exit(ok ? 0 : 1);
