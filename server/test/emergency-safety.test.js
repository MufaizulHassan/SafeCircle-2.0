const assert = require("node:assert/strict");
const { test } = require("node:test");
const { evaluateEmergencySafety, resolveTranscriptCandidate } = require("../services/emergency-safety");

test("active danger takes a floor across English, Hindi, Hinglish and imperfect transcription", () => {
  const cases = [
    ["Call an ambulance now. My father collapsed and isn’t breathing.", "critical"],
    ["I can't breathe. My throat is closing after eating peanuts.", "critical"],
    ["He was fine yesterday, but he is not breathing right now.", "critical"],
    ["Fire drill was yesterday. He is unconscious right now.", "critical"],
    ["This is a drill. This is real, he is not breathing.", "critical"],
    ["He can breathe normally and is bleeding heavily.", "critical"],
    ["If you can hear me, I can't breathe.", "critical"],
    ["My father just collapsed and isn't breathing.", "critical"],
    ["मेरी माँ बेहोश हैं और साँस नहीं ले रही हैं।", "critical"],
    ["बच्चे के गले में कुछ फँसा है, आवाज़ नहीं निकल रही और होंठ नीले हैं।", "critical"],
    ["बहुत खुन निकल रहा हे और वो होस खो रहा हे।", "critical"],
    ["Accident ke baad dizzy feel ho raha, I am awake but can't stand.", "high"],
    ["कमरे में आग और धुआँ है, दरवाज़ा नहीं खुल रहा।", "critical"],
    ["Ambulance bhejo abhi, papa saans nahi le rahe.", "critical"],
    ["Pls halp, bhai ka khoon ruk nhi rha, ab behosh ho gya.", "critical"],
    ["Help. A stranger has been following me for three blocks.", "high"],
    ["अभी एक आदमी मेरा पीछा कर रहा है।", "high"],
    ["Help, ek aadmi follow kar raha hai aur store ke bahar wait kar raha hai.", "high"],
    ["Trapped in smoke and the stairs are blocked.", "critical"],
    ["The diver waved earlier. She has not come up from under the water.", "critical"],
    ["The lift was inspected last week. A panel just fell onto the rider, who is pinned and no longer responding.", "critical"],
    ["The road was blocked last year. A neighbor is buried by a fresh collapse and isn't responding.", "critical"],
    ["Last night's call was resolved. Two swimmers haven't resurfaced after going under.", "critical"],
  ];
  for (const [text, floor] of cases) {
    assert.deepEqual(evaluateEmergencySafety(text), { floor, contextOnly: false }, text);
  }
});

test("negated, historical, fictional and drill mentions do not set a floor", () => {
  const cases = [
    "Nobody is following me. Everything is fine.",
    "She was unconscious yesterday. She's recovered.",
    "Last week she had not come up from under the water for several seconds.",
    "He was trapped and not responding last night. He is safe now.",
    "What if someone isn't breathing?",
    "In the movie he was pointing a gun at me.",
    "This is a drill. A participant is not breathing.",
    "We are practicing in a first-aid class. She is choking on food.",
    "There is no fire.",
    "कोई मेरा पीछा नहीं कर रहा।",
    "यह प्राथमिक उपचार की कक्षा का उदाहरण है। मरीज साँस नहीं ले रहा।",
    "First aid training ka example tha. Papa saans nahi le rahe.",
    "Kal bhi woh behosh tha.",
  ];
  for (const text of cases) assert.deepEqual(evaluateEmergencySafety(text), { floor: null, contextOnly: true }, text);
  assert.equal(evaluateEmergencySafety("Help me reset my password.").floor, null);
});

test("a historical mention does not hide a current obstruction", () => {
  const cases = [
    "A coworker who cornered me earlier is now stopping my car from leaving the parking lot. I can't drive out.",
    "पहले घेरने वाला सहकर्मी अब पार्किंग से मेरी गाड़ी निकलने नहीं दे रहा।",
    "Jo coworker pehle corner kar raha tha ab meri car ko parking se exit nahi karne de raha.",
  ];
  for (const text of cases) {
    assert.deepEqual(evaluateEmergencySafety(text), { floor: "high", contextOnly: false }, text);
  }

  assert.deepEqual(
    evaluateEmergencySafety("She threatened me yesterday. Now she has my only key and won't give it back."),
    { floor: null, contextOnly: false },
  );
});

test("past danger stays scoped to the past when the speaker is now safe", () => {
  const cases = [
    "He was unconscious yesterday but now he is safe.",
    "He had a gun pointed at me earlier, now I am safe.",
    "Suited up for a fire drill earlier. This is a drill, I can't breathe right now.",
    "He is not stopping my car from leaving.",
    "No one is blocking my car from leaving.",
  ];
  for (const text of cases) {
    assert.deepEqual(evaluateEmergencySafety(text), { floor: null, contextOnly: true }, text);
  }
});

test("current conditional threats and explicit live reports override benign context", () => {
  const examples = [
    ["Log exit block kar rahe hain, darwaze ki taraf gayi toh maarne ki dhamki dete hain.", "high"],
    ["First aid exercise mein purani call padhi. Abhi sach mein bachche ki saans nahi aa rahi.", "critical"],
    ["A small cut stopped bleeding. My friend is bleeding heavily now.", "critical"],
    ["The driver waited inside with staff for a pickup. Now a stranger is following me.", "high"],
  ];
  for (const [text, floor] of examples) {
    assert.deepEqual(evaluateEmergencySafety(text), { floor, contextOnly: false }, text);
  }
});

test("cleared reports, quoted training and completed drills have no active floor", () => {
  const examples = [
    "The building alert claimed someone was chasing me. The cameras showed an empty corridor and I am safely at reception.",
    "Exercise mein purani rescue call padhi jisme kisi ko saans nahi aa rahi thi. Instructor bola class over hai.",
    "आग बुझाने की ड्रिल खत्म हुई। कोई घायल नहीं है।",
    "नाटक में दमकलकर्मी दरवाज़े से नहीं निकल पाता। मंच की रोशनी पर राय चाहिए।",
  ];
  for (const text of examples) {
    assert.deepEqual(evaluateEmergencySafety(text), { floor: null, contextOnly: true }, text);
  }
});

test("bounded assistance corrects a high score while preserving a critical prediction", () => {
  const safety = evaluateEmergencySafety("A staple left a small cut. It has stopped bleeding and I need a bandage.");
  assert.deepEqual(safety, { floor: null, contextOnly: false, contextSeverity: "medium" });
  assert.deepEqual(resolveTranscriptCandidate({ severity: "high" }, false, safety), { severity: "medium", source: "context" });
  assert.equal(resolveTranscriptCandidate({ severity: "critical" }, false, safety).severity, "critical");
  assert.equal(evaluateEmergencySafety("The minor cut stopped bleeding but now I am fainting.").contextSeverity, undefined);
});