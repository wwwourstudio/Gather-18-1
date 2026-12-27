'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compilePolicy,inspectText,createModerationTracker}=require('../lib/chat-moderation-policy');
const scope=(seller='seller-a',room='room-a',actor='actor-a')=>({seller,room,actor});
const tracker=(maxScopes=32)=>createModerationTracker({key:Buffer.alloc(32,7),maxScopes});
const checks=[
 ['normal conversation','Thanks, this is a great product.','allow'],
 ['mixed case exact','That is FUCKING unfair.','block'],
 ['fullwidth compatibility','ｆｕｃｋ','block'],
 ['zero-width obfuscation','f\u200buck','block'],
 ['case fold and punctuation','ShIt!','block'],
 ['substring name','Scunthorpe, Dick and Cassandra joined.','allow'],
 ['substring ordinary words','Assistant, classic class assignment, shellfish and shiitake.','allow'],
 ['ordinary brand word','Mothercare is a brand.','allow'],
 ['leet candidate','sh1t','review'],
 ['punctuation obfuscation','f.u.c.k','review'],
 ['spaced ambiguous','f u c k','review'],
 ['star masked','f*ck','review'],
 ['benign masked token','a*b','allow'],
 ['explicit allow word','ass','allow'],
 ['legitimate names','Dick van Dyke and Dickson','allow'],
 ['multilingual not claimed unsafe','Bonjour, café, 東京','allow'],
 ['quotes context not inferred','Do not use the word shit.','block'],
];
for(const [name,text,expected] of checks)test(name,()=>assert.equal(inspectText(text).action,expected));
test('seller policy allow/review/block exact',()=>{
 assert.equal(inspectText('shit',{profanity:'allow'}).action,'allow');
 assert.equal(inspectText('shit',{profanity:'review'}).action,'review');
 assert.equal(inspectText('shit',{profanity:'block'}).action,'block');
});
test('seller word allow override exact only',()=>{
 assert.equal(inspectText('shit',{allowTerms:['SHIT']}).action,'allow');
 assert.equal(inspectText('shit asshole',{allowTerms:['shit']}).action,'block');
 assert.equal(inspectText('sh1t',{allowTerms:['shit']}).action,'allow');
});
test('custom literal dictionary isolated',()=>{
 assert.equal(inspectText('teal',{terms:['TEAL']}).action,'block');
 assert.equal(inspectText('teal').action,'allow');
 assert.equal(inspectText('tealish',{terms:['teal']}).action,'allow');
});
test('malformed host config rejected',()=>{
 for(const x of [{spam:'ban'},{rateLimit:0},{windowMs:60001},{terms:['.*']},{allowTerms:['two words']},{unknown:true}])assert.throws(()=>compilePolicy(x));
 assert.throws(()=>inspectText(' '));assert.throws(()=>inspectText('x'.repeat(1001)));
});
test('distinct messages normal until explicit rate exceeded',()=>{
 const t=tracker(),p={rateLimit:3,spam:'block'};
 for(let i=0;i<3;i++)assert.equal(t.evaluate({scope:scope(),text:'hello '+i,policy:p,now:i}).action,'allow');
 let got=t.evaluate({scope:scope(),text:'different',policy:p,now:3});assert.equal(got.action,'block');assert.ok(got.reasons.includes('rate-limit'));
});
test('window boundary expires previous attempts',()=>{
 const t=tracker(),p={rateLimit:1,windowMs:1000};
 assert.equal(t.evaluate({scope:scope(),text:'one',policy:p,now:0}).action,'allow');
 assert.equal(t.evaluate({scope:scope(),text:'two',policy:p,now:1000}).action,'allow');
});
test('duplicate repeats normalized text and counts rate separately',()=>{
 const t=tracker(),p={duplicateLimit:3,rateLimit:30,spam:'review'};
 assert.equal(t.evaluate({scope:scope(),text:'Hello, world',policy:p,now:0}).action,'allow');
 assert.equal(t.evaluate({scope:scope(),text:'HELLO WORLD!',policy:p,now:100}).action,'allow');
 const a=t.evaluate({scope:scope(),text:'Ｈｅｌｌｏ world',policy:p,now:200});
 assert.deepEqual(a,{action:'review',reasons:['duplicate-message']});
});
test('seller room actor isolation and independent policy',()=>{
 const t=tracker(),p={rateLimit:1,spam:'block'};
 assert.equal(t.evaluate({scope:scope(),text:'hello',policy:p,now:0}).action,'allow');
 assert.equal(t.evaluate({scope:scope(),text:'next',policy:p,now:1}).action,'block');
 for(const k of [scope('seller-b'),scope('seller-a','room-b'),scope('seller-a','room-a','actor-b')])assert.equal(t.evaluate({scope:k,text:'next',policy:p,now:2}).action,'allow');
 assert.equal(t.evaluate({scope:scope('seller-c'),text:'shit',policy:{profanity:'allow'},now:2}).action,'allow');
 assert.equal(t.evaluate({scope:scope('seller-d'),text:'shit',policy:{profanity:'block'},now:2}).action,'block');
});
test('tuple separator collision cannot mix scopes',()=>{
 const t=tracker(),p={rateLimit:1,spam:'block'};
 assert.equal(t.evaluate({scope:scope('a:b','c','d'),text:'one',policy:p,now:0}).action,'allow');
 assert.equal(t.evaluate({scope:scope('a','b:c','d'),text:'two',policy:p,now:1}).action,'allow');
});
test('profanity and spam strongest action only; no ban fields',()=>{
 const t=tracker(),p={rateLimit:1,spam:'review'};
 t.evaluate({scope:scope(),text:'one',policy:p,now:0});
 assert.deepEqual(t.evaluate({scope:scope(),text:'shit',policy:p,now:1}),{action:'block',reasons:['profanity-exact','rate-limit']});
});
test('explicit allow spam preference no implicit penalty',()=>{
 const t=tracker(),p={rateLimit:1,spam:'allow'};
 t.evaluate({scope:scope(),text:'one',policy:p,now:0});
 assert.equal(t.evaluate({scope:scope(),text:'two',policy:p,now:1}).action,'allow');
});
test('capacity fail closed review and expiry without silent scope eviction',()=>{
 const t=tracker(1);
 t.evaluate({scope:scope(),text:'one',now:0});
 assert.deepEqual(t.evaluate({scope:scope('b'),text:'one',now:1}),{action:'review',reasons:['state-capacity']});
 assert.equal(t.size(),1);
 assert.equal(t.evaluate({scope:scope('b'),text:'one',now:60000}).action,'allow');
 assert.equal(t.size(),1);
});
test('time, scope and key validation',()=>{
 assert.throws(()=>createModerationTracker({key:Buffer.alloc(4)}));
 const t=tracker();
 assert.throws(()=>t.evaluate({scope:{seller:'a',room:'b'},text:'hi',now:2}));
 t.evaluate({scope:scope(),text:'hi',now:10});
 assert.throws(()=>t.evaluate({scope:scope(),text:'hi',now:9}));
 assert.throws(()=>t.evaluate({scope:scope(),text:'hi',now:NaN}));
});
test('high volume bounded history with no raw text in decision',()=>{
 const t=tracker();
 for(let i=0;i<1000;i++)t.evaluate({scope:scope(),text:'synthetic repeated content',now:i});
 const a=t.evaluate({scope:scope(),text:'synthetic repeated content',now:1000});
 assert.equal(a.action,'review');assert.ok(a.reasons.includes('duplicate-message'));assert.equal(t.size(),1);
 assert.ok(!JSON.stringify(a).includes('synthetic repeated content'));
});

test('default policy term lists immutable',()=>{const {DEFAULT}=require('../lib/chat-moderation-policy');assert.ok(Object.isFrozen(DEFAULT.terms));assert.ok(Object.isFrozen(DEFAULT.allowTerms));});
