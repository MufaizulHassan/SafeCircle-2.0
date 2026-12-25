const SEVERITY_LEVELS = ["low", "medium", "high", "critical"];

const critical = [
  /\b(?:trapped|pinned|buried|crushed)\b.{0,60}\b(?:isn'?t|aren'?t|not|no longer) responding\b/u,
  /\b(?:(?:has not|have not|hasn'?t|haven'?t) (?:(?:come|came) (?:back )?up from under (?:the )?water|resurfaced after going under)|(?:one side of .{0,20}face|face.{0,20}(?:drooped|drooping)).{0,40}(?:one side|suddenly|slurred)|(?:wall|roof) has fallen on (?:my|a|the|someone))\b/u,
  /(?:साँस|सांस)\s*(?:भी\s*)?(?:नहीं|नही)\s*(?:आ|ले)|गले\s+में.{0,28}(?:फँस|फंस|अटक)|(?:होस|होश)\s*खो|कई गोलियाँ खा ली|गाड़ी के नीचे दब|अभी.{0,10}गर्दन दब|चेहरे का एक हिस्सा लटक|पानी में.{0,35}सतह पर नहीं दिख/u,
  /\b(?:pool ke neeche.{0,35}movement nahi|face ek side gir gaya|driver steering mein phansa|bahut saari medicines le li)\b/u,
  /\b(?:(?:can(?:not|'?t)|unable to|couldn'?t)\s+(?:get (?:any )?air|breathe)|(?:not|isn'?t|aren'?t|stopped)\s+breathing|no pulse|throat (?:is )?closing|(?:is|am) choking|choking on|unconscious|won'?t wake up|(?:collapsed|collapsed and) (?:and )?(?:isn'?t responding|won'?t wake))\b/u,
  /\b(?:(?:sa+a?ns|sans)\s+(?:(?:bilkul|hi)\s+)?(?:nahi|nahin|nai|nhi)\s+(?:aa|a)\s*(?:rahi|rhi|rahe|rhe|raha|rha)|(?:sa+a?ns|sans)\s+(?:nahi|nahin|nhi)\s+le\s+(?:rahe|rhe|rahi|rhi|raha|rha)|behosh|gale mein .{0,36}(?:atak|phans))\b/u,
  /(?:साँस|सांस|श्वास)\s*(?:बिल्कुल\s*)?(?:नहीं|नही)\s*(?:आ|ले|चल)|बेहोश|होस\s*खो|होश\s*खो|गले में .{0,32}(?:फँस|फंस|अटक)/u,
  /\b(?:(?:there(?:'s| is) a fire|fire (?:has )?broken out) (?:in|at)|(?:house|building|flat|room) (?:is |on )?on fire|(?:trapped|stuck|locked in).{0,45}(?:fire|smoke)|(?:drowning|bleeding (?:heavily|uncontrollably)|(?:bleed(?:ing|in)|blood).{0,30}(?:won'?t|can'?t) stop))\b/u,
  /\b(?:(?:building|room|ghar|flat)\s+(?:mein|me|mai)\s+(?:fire|aag)\s+(?:hai|lagi)|(?:khoon|khun)\s+(?:bilkul\s+)?(?:ruk|rukh)\s+(?:nahi|nhi|nahin)|(?:gun|knife).{0,20}(?:mujh pe|mere upar|mujhe abhi))\b/u,
  /(?:आग\s*(?:लगी|और धुआँ|और धुआं)|(?:खून|खुन)\s*(?:बहुत|रुक\s*नहीं)|पानी.{0,28}(?:डूब रहा|डूब रही)|चाकू.{0,24}हमला)/u,
  /\b(?:(?:pointing|aiming) (?:a |the )?gun (?:at|towards?)|gun (?:on|pointed at) me|(?:has |have )?just (?:stabbed|shot) (?:me|him|her|someone)|(?:attacking|stabbing) .{0,40} with (?:a |the )?(?:knife|gun)|stabbed me|(?:took|swallowed) too many (?:pills|tablets)|(?:stab kiya|goli maari))\b/u,
];
const high = [
  /\b(?:stopping|blocking) (?:my|our) (?:car|vehicle) from (?:leaving|driving out)\b/u,
  /(?:मेरी|हमारी)\s+(?:गाड़ी|कार)\s+(?:को\s+)?.{0,24}निकलने\s+(?:नहीं|नही)\s+दे/u,
  /\b(?:meri|hamari)\s+(?:car|gaadi|gadi)\b.{0,45}\b(?:exit|nikalne|jaane)\s+(?:nahi|nahin|nhi)\s+(?:karne\s+)?de\b/u,
  /\b(?:(?:won'?t|refuses to) stop or let (?:me|us) out|not allowed to leave|(?:can'?t|cannot) stand after (?:the |a )?(?:crash|accident|fall)|ankle tedha|(?:accident|crash) ke baad.{0,32}(?:dizzy|chakkar)|haath (?:pakda|pakkad).{0,35}(?:let go nahi|chhod nahi)|keys? le li.{0,45}bahar nahi jana)\b/u,
  /(?:मुझे मारेगा|धमका रहा|पैर टेढ़ा|चक्कर.{0,28}उठ नहीं|हाथ.{0,18}पकड़ लिया)/u,
  /\b(?:(?:someone|somebody|a stranger|a man|this man|that man|he|she|they) (?:is |are |has been |have been )?(?:following|chasing|stalking) (?:me|us)|(?:i am|i'?m|we are|we'?re) being (?:followed|folowed|chased|stalked)|(?:is |are |keeps? )?(?:threatening|threatens?) to (?:hurt|hit|kill) (?:me|us)|(?:won'?t|will not|refuses to) (?:let|allow) (?:me|us) (?:leave|out|get out)|(?:broke |breaking |trying to break )(?:(?:in|into)\b|.{0,30}\b(?:window|door)\b)|(?:i can'?t|cannot) (?:stand|walk).{0,40}(?:fall|crash|accident)|(?:bone|ankle) (?:is |looks )?(?:broken|bent|deformed)|(?:dog|animal) (?:just )?bit .{0,22}deeply)\b/u,
  /(?:मेरा|हमारा|मेरे)\s*पीछा\s*कर|(?:मारने की|चोट पहुँचाने की)\s*धमकी|(?:मुझे|हमें).{0,24}(?:उतरने|जाने)\s*(?:नहीं|नही)\s*दे|(?:दरवाज़ा|दरवाजा|खिड़की).{0,27}तोड़कर अंदर|गहरा काटा/u,
  /\b(?:(?:follow|peecha)\s+kar\s+(?:raha|rha|rahi|rhi|rahe)\s+(?:hai|hain)|(?:dhamki|dhamkee)\s+de\s+(?:raha|rha|rahi|rhi)|(?:utarne|jaane|jane)\s+(?:nahi|nhi|nahin)\s+de|(?:deep bite kiya|window todne ki koshish))\b/u,
];

const simulation = /\b(?:(?:this (?:is|was)|it (?:is|was)) (?:just )?(?:a )?(?:drill|roleplay|training exercise|hypothetical|quiz)|(?:fire|emergency|evacuation) drill|first[- ]aid (?:class|quiz|training)|(?:in|from|for) (?:the|a|my) (?:movie|film|story|script|game)|(?:practice|rehearsing|pretend)(?:d|ing)? (?:saying|scenario|what to say|that))\b|(?:अभ्यास|कक्षा का उदाहरण|सिर्फ़? (?:एक )?फ़?िल्म)|\b(?:drill thi|training ka example|bas film thi|story ka plot|class mein .{0,28}practice)\b/u;
const actual = /\b(?:this is real|(?:this is )?not a drill|real emergency|actual injury|actually (?:happening|collapsed|is not breathing))\b|(?:यह सच है|असली आपात स्थिति)|\b(?:real mein|sach mein ho raha)\b/u;
const current = /\b(?:now|currently|still|just (?:collapsed|happened|fell|crashed|grabbed|started)|ab|abhi)\b|(?<![\p{L}\p{M}])(?:अब|अभी|इस वक्त)(?![\p{L}\p{M}])/u;
const resolved = /^(?:now\s+)?(?:(?:i am|i'm|we are|we're|he is|she is|they are)\s+(?:(?:now|back home and|home and)\s+)?safe\b|(?:सब ठीक हैं|हम सुरक्षित हैं|मैं सुरक्षित हूँ)|(?:main|hum)\s+(?:ab\s+)?safe\s+(?:hoon|hain)\b)/u;
const historical = /\b(?:yesterday|last (?:night|week|month|year)|earlier|years? ago|used to|when i was a child|past incident)\b|(?<![\p{L}\p{M}])(?:कल|पहले|पिछले सप्ताह|बीती रात)(?![\p{L}\p{M}])|\b(?:kal|pehle|pichli raat)\b/u;
const hypothetical = /^(?:what if|suppose|imagine|if (?:i|he|she|they|someone|anyone|a person|you) (?!can hear me\b|are there\b|can help\b))|^(?:अगर|यदि|\bagar\b)/u;
const negated = /\b(?:no(?:body| one) (?:is |was |has been )?(?:following|chasing|pointing|attacking|choking|bleeding|stopping|blocking)|(?:i am|i'?m|we are|we'?re) not being (?:followed|folowed|attacked)|(?:do not|don'?t|doesn'?t) need (?:an? )?ambulance|(?:no|never was a) (?:fire|attack|threat|emergency)|(?:not|never|no longer|isn'?t|wasn'?t|aren'?t|weren'?t) (?:on fire|unconscious|in danger|choking|bleeding|stopping|blocking)|can breathe (?:fine|normally)|can breathe now)\b|(?:कोई (?:मेरा )?पीछा नहीं|एम्बुलेंस की ज़रूरत नहीं|अब साँस ठीक|सब ठीक हैं)|\b(?:follow nahi kar raha|ambulance nahi chahiye|ab breathing normal)\b/u;

function matches(patterns, text) {
  return patterns.some((pattern) => pattern.test(text));
}

function evaluateEmergencySafety(text) {
  const normalized = text.normalize("NFKC")
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[\u200b-\u200d\ufeff]/gu, "")
    .toLowerCase();
  const clauses = normalized.split(/[.!?;।\r\n]+|,?\s+\b(?:but|however|lekin)\b\s+|\s+(?:लेकिन|मगर|पर अब)\s+|(?:,?\s+and\s+|,\s+)(?=(?:now|he|she|they|i|we|the|my|is|are)\b)/u);
  let floor = null;
  let scenario = false;
  let sawNonActiveContext = false;
  let sawCurrentClause = false;

  for (const raw of clauses) {
    const clause = raw.trim();
    if (!clause) continue;
    const isActual = actual.test(clause);
    if (isActual) scenario = false;
    const simulated = !isActual && simulation.test(clause);
    const history = historical.exec(clause);
    const afterHistory = history ? clause.slice(history.index + history[0].length).trim() : "";
    const switchesToPresent = history && current.test(afterHistory);
    const presentClause = switchesToPresent ? afterHistory : clause;
    const pastOnly = history && !current.test(clause);
    if (simulated && !pastOnly && !/\b(?:over|finished|ended)\b|खत्म/u.test(clause)) scenario = true;
    if (scenario || simulated || hypothetical.test(clause) || pastOnly ||
        negated.test(presentClause) || resolved.test(presentClause)) {
      sawNonActiveContext = true;
      continue;
    }
    if (matches(critical, presentClause)) return { floor: "critical", contextOnly: false };
    if (matches(high, presentClause)) floor = "high";
    if (isActual || current.test(presentClause)) sawCurrentClause = true;
  }
  return { floor, contextOnly: !floor && sawNonActiveContext && !sawCurrentClause };
}

module.exports = { SEVERITY_LEVELS, evaluateEmergencySafety };
