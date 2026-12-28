import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import * as SDK from "microsoft-cognitiveservices-speech-sdk";
import { getSession } from "../utils/session";
import "./BeginningReader.css";

const items = [
  ["m", "m", ["m", "s", "f", "n"]], ["s", "s", ["n", "s", "m", "f"]],
  ["f", "f", ["s", "n", "f", "m"]], ["n", "n", ["f", "m", "n", "s"]],
  ["l", "l", ["r", "l", "v", "z"]], ["r", "ɹ", ["v", "z", "r", "l"]],
  ["v", "v", ["l", "v", "r", "z"]], ["z", "z", ["r", "l", "z", "v"]],
  ["w", "w", ["h", "s", "w", "m"]], ["h", "h", ["w", "h", "n", "f"]]
];
const API = import.meta.env.VITE_API_URL || "";
const vowels = {
  a: { ENG: "æ", FIL: "a" }, e: { ENG: "ɛ", FIL: "ɛ" },
  i: { ENG: "ɪ", FIL: "i" }, o: { ENG: "ɑ", FIL: "o" },
  u: { ENG: "ʌ", FIL: "u" },
};

function shuffle(values) {
  const shuffled = [...values];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

export default function BeginningReader() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const language = params.get("lang") === "FIL" ? "FIL" : "ENG";
  const [answers, setAnswers] = useState([]);
  const [questions] = useState(() => shuffle(items.map(([letter, sound, choices]) => [letter, sound, shuffle(choices), typeof sound === "string" ? Object.keys(vowels)[Math.floor(Math.random() * 5)] : null])));
  const [playing, setPlaying] = useState(false);
  const [heard, setHeard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const audioRef = useRef(null);
  const item = questions[answers.length];

  useEffect(() => () => { audioRef.current?.close(); audioRef.current = null; }, []);

  const play = async () => {
    setError(""); setPlaying(true);
    let synthesizer;
    try {
      const audio = new AudioContext();
      audioRef.current = audio;
      await audio.resume();
      const session = getSession();
      const response = await fetch(`${API}/api/speech/token`, { method: "POST", headers: { "X-Learner-Id": session?.user?.id || "", Authorization: `Bearer ${session?.token || ""}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Could not play the sound.");
      const config = SDK.SpeechConfig.fromAuthorizationToken(data.token, data.region);
      synthesizer = new SDK.SpeechSynthesizer(config, null);
      const voice = language === "FIL" ? "fil-PH-BlessicaNeural" : "en-US-JennyNeural";
      const locale = language === "FIL" ? "fil-PH" : "en-US";
      const phoneme = typeof item[1] === "string" ? item[1] + vowels[item[3]][language] : item[1][language];
      const sound = `<phoneme alphabet="ipa" ph="${phoneme}">${item[0]}${item[3] || ""}</phoneme>`;
      const ssml = `<speak version="1.0" xml:lang="${locale}"><voice name="${voice}"><prosody rate="0.5" volume="x-loud">${sound}</prosody></voice></speak>`;
      const output = await new Promise((resolve, reject) => synthesizer.speakSsmlAsync(ssml, value => value.reason === SDK.ResultReason.SynthesizingAudioCompleted ? resolve(value) : reject(new Error("Could not play the sound. Please try again.")), reject));
      const decoded = await audio.decodeAudioData(output.audioData.slice(0));
      const samples = decoded.getChannelData(0);
      let peak = 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      if (peak < 0.0001) throw new Error("The sound could not be heard. Please try again.");
      const source = audio.createBufferSource();
      source.buffer = decoded;
      const gain = audio.createGain();
      gain.gain.value = Math.min(10, 0.85 / peak);
      source.connect(gain);
      gain.connect(audio.destination);
      await new Promise(resolve => { source.onended = resolve; source.start(); });
      setHeard(true);
    } catch (e) { setError(e.message || "Could not play the sound. Please try again."); }
    finally { synthesizer?.close(); if (audioRef.current) { await audioRef.current.close().catch(() => {}); audioRef.current = null; } setPlaying(false); }
  };

  const choose = async (answer) => {
    const next = [...answers, answer];
    if (next.length < items.length) { setAnswers(next); setHeard(false); return; }
    setSaving(true); setError("");
    try {
      const session = getSession();
      const answersByLetter = new Map(questions.map(([letter], index) => [letter, next[index]]));
      const orderedAnswers = items.map(([letter]) => answersByLetter.get(letter));
      const response = await fetch(`${API}/api/learners/beginning-reader/v2`, { method: "POST", headers: { "Content-Type": "application/json", "X-Learner-Id": session?.user?.id || "", Authorization: `Bearer ${session?.token || ""}` }, body: JSON.stringify({ language, answers: orderedAnswers, version: 1 }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || "Could not save your result.");
      setResult(data);
    } catch (e) { setError(e.message || "Could not save your result. Please try again."); }
    finally { setSaving(false); }
  };

  return <main className="beginning-reader"><section className="beginning-reader__card">
    {result ? <div className="beginning-reader__complete" role="status"><img src="/greatjob.png" alt="" /><span className="beginning-reader__badge">{language === "FIL" ? "TAPOS NA ANG GAWAIN" : "ACTIVITY COMPLETE"}</span><h1>{language === "FIL" ? "Mahusay na pagsubok!" : "Good try!"}</h1><p>{language === "FIL" ? "Tutulungan ka ng iyong guro na magsanay. Patuloy lang sa pag-aaral!" : "Your teacher will help you practice. Keep learning and trying your best!"}</p><button onClick={() => navigate(`/flashcards?lang=${language}`)}>{language === "FIL" ? "Bumalik sa Flashcards" : "Back to Flashcards"}</button></div> : <>
      <div className="beginning-reader__top"><span className="beginning-reader__badge">{language === "FIL" ? "PAGSASANAY SA PAKIKINIG" : "LISTENING ACTIVITY"}</span><span className="beginning-reader__count">{answers.length + 1} / {items.length}</span></div>
      <div className="beginning-reader__progress" aria-label={`Question ${answers.length + 1} of ${items.length}`}><div style={{ width: `${(answers.length / items.length) * 100}%` }} /></div>
      <h1>{language === "FIL" ? "Pakinggan at piliin" : "Listen and choose"}</h1>
      <p className="beginning-reader__instruction">{language === "FIL" ? "Pakinggan ang tunog. Piliin ang unang letra." : "Listen to the sound. Choose the first letter."}</p>
      <button className="beginning-reader__play" onClick={play} disabled={playing || saving}>{playing ? "Playing…" : heard ? "Play sound again" : "Play sound"}</button>
      <div className="beginning-reader__choices">{item[2].map(letter => <button key={letter} onClick={() => choose(letter)} disabled={!heard || playing || saving}>{letter}</button>)}</div>
      {error && <p role="alert">{error}</p>}
      <button className="beginning-reader__back" onClick={() => navigate(`/flashcards?lang=${language}`)} disabled={saving}>Back to Flashcards</button>
    </>}
  </section></main>;
}
