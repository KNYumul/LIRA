import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import "./FlashcardSession.css";
import CompletionScreenNormal from "../components/CompletionScreenNormal";
import FlashcardReader from "../components/FlashcardReader";
import { getSession } from "../utils/session";
import { liraAlert } from "../utils/alerts";

const API_URL = import.meta.env.VITE_API_URL || "";
const bgSession = "/UI_Designs/BACKGROUND/backdrop_flashcards.svg";
const LABELS = { easy: "Easy", medium: "Medium", hard: "Hard" };

export default function FlashcardSession() {
  const { difficulty } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const lang = searchParams.get("lang") === "FIL" ? "FIL" : "ENG";
  const [cards, setCards] = useState([]);
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const current = cards[index];
  const label = LABELS[difficulty] || "Easy";
  const languageLabel = lang === "FIL" ? "Filipino" : "English";
  const saveReadingOutcome = async (outcome) => {
    const response = await fetch(`${API_URL}/api/flashcards/reading-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Learner-Id": getSession()?.user?.id || "" },
      body: JSON.stringify({ outcome }),
    });
    if (!response.ok) throw new Error("Could not save your reading status.");
    return response.json();
  };
  const handleStartTimeout = async () => {
    try { await saveReadingOutcome("cannot_start_reading"); } catch { /* The timeout guidance still needs to be shown. */ }
    const choice = await liraAlert.fire({ icon: "info", title: "Let's try another activity", text: "We didn't hear you start reading. Try the flashcard again or try a short listening activity.", showCancelButton: true, confirmButtonText: "Start listening activity", cancelButtonText: "Try again", allowOutsideClick: false });
    if (choice.isConfirmed) navigate(`/beginning-reader?lang=${lang}`);
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true); setError(""); setFinished(false);
      try {
        const learnerId = getSession()?.user?.id;
        const response = await fetch(`${API_URL}/api/flashcards?category=${encodeURIComponent(difficulty)}&lang=${lang}`, { headers: { "X-Learner-Id": learnerId || "" } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || "Could not load flashcards.");
        if (!cancelled) { setCards(data); setIndex(0); }
      } catch (loadError) { if (!cancelled) setError(loadError.message || "Could not load flashcards."); }
      finally { if (!cancelled) setLoading(false); }
    };
    load();
    return () => { cancelled = true; };
  }, [difficulty, lang]);

  if (finished) return <CompletionScreenNormal onBack={() => navigate(`/flashcards?lang=${lang}`)} backLabel="Back to Flashcards" />;

  return <div className="fs-page" style={{ backgroundImage: `url(${bgSession})` }}>
    <header className="fs-header"><button className="fs-back" onClick={() => navigate(`/flashcards?lang=${lang}`)} aria-label="Back">←</button><h1 className="fs-title">{label} · {languageLabel}</h1></header>
    <main className="fs-main">
      {loading && <div className="fs-message">Loading your teacher's flashcards...</div>}
      {!loading && error && <div className="fs-message fs-message--error">{error}</div>}
      {!loading && !error && !current && <div className="fs-message">Your teacher has not added any {label.toLowerCase()} {lang} flashcards yet.</div>}
      {!loading && !error && current && <div className="fs-card-stack">
        <div className="fs-card-shadow" aria-hidden="true" />
        <div className="fs-card">
          <div className="fs-card__top"><span className="fs-card__number">{index + 1}</span>
          {/* <span className="fs-card__total">
            /{cards.length}</span> */}
            </div>
          <FlashcardReader key={`${difficulty}-${lang}-${index}-${current._id || current.id || current.content}`} text={current.content} language={lang} onFlashcardCompleted={() => saveReadingOutcome("completed")} onStartTimeout={handleStartTimeout} />
          <div className="fs-navigation"><button type="button" disabled={index === 0} onClick={() => setIndex((value) => value - 1)}>Previous</button><button type="button" onClick={() => index === cards.length - 1 ? setFinished(true) : setIndex((value) => value + 1)}>{index === cards.length - 1 ? "Finish" : "Next"}</button></div>
        </div>
      </div>}
    </main>
  </div>;
}
