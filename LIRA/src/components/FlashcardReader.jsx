import { useEffect, useMemo, useRef, useState } from 'react';
import * as SDK from 'microsoft-cognitiveservices-speech-sdk';
import { getSession, SESSION_END_EVENT } from '../utils/session';
import { isInactivityPaused } from '../utils/inactivityPause';
import { readingWords, normalizedWord, readingProgress } from '../utils/readingTracking';

const API_URL = import.meta.env.VITE_API_URL || '';

export default function FlashcardReader({ text, language, onFlashcardCompleted, onStartTimeout }) {
  const [listening, setListening] = useState(false);
  const [speechReady, setSpeechReady] = useState(false);
  const [count, setCount] = useState(0);
  const [incorrectWords, setIncorrectWords] = useState(new Set());
  const [status, setStatus] = useState('Tap the microphone to read aloud.');
  const recognizerRef = useRef(null);
  const tokenRequestRef = useRef(null);
  const requestRef = useRef(0);
  const committedRef = useRef({ count: 0, incorrectWords: new Set() });
  const firstWordTimerRef = useRef(null);
  const firstWordReadRef = useRef(false);
  const words = useMemo(() => readingWords(text), [text]);

  const stop = (message = 'Microphone turned off. Tap the microphone to read again.') => {
    window.clearTimeout(firstWordTimerRef.current);
    firstWordTimerRef.current = null;
    requestRef.current += 1;
    tokenRequestRef.current?.abort();
    tokenRequestRef.current = null;
    const recognizer = recognizerRef.current;
    recognizerRef.current = null;
    setListening(false);
    setSpeechReady(false);
    setStatus(message);
    if (recognizer) recognizer.stopContinuousRecognitionAsync(() => recognizer.close(), () => recognizer.close());
  };

  useEffect(() => {
    const stopForSessionEnd = () => stop('You have been logged out.');
    window.addEventListener(SESSION_END_EVENT, stopForSessionEnd);
    return () => {
      window.removeEventListener(SESSION_END_EVENT, stopForSessionEnd);
      window.clearTimeout(firstWordTimerRef.current);
      firstWordTimerRef.current = null;
      stop();
    };
  }, []);

  const start = async () => {
    const request = ++requestRef.current;
    if (committedRef.current.count >= words.length) {
      committedRef.current = { count: 0, incorrectWords: new Set() };
    }
    setListening(true);
    setSpeechReady(false);
    setCount(committedRef.current.count);
    setIncorrectWords(new Set(committedRef.current.incorrectWords));
    setStatus('Microphone Connecting…');
    // Interim revisions replace provisional marks; only final results commit them.
    const updateReading = (transcript, final) => {
      const committed = committedRef.current;
      const result = readingProgress(words.slice(committed.count), transcript, language);
      const nextCount = committed.count + result.count;
      const errors = new Set([...committed.incorrectWords,
        ...result.incorrectWordIndices.map((index) => committed.count + index)]);
      if (final) committedRef.current = { count: nextCount, incorrectWords: errors };
      setCount(nextCount);
      setIncorrectWords(errors);
      if (nextCount > 0 && !firstWordReadRef.current) {
        firstWordReadRef.current = true;
        window.clearTimeout(firstWordTimerRef.current);
        firstWordTimerRef.current = null;
      }
      return nextCount;
    };
    try {
      const controller = new AbortController();
      tokenRequestRef.current = controller;
      const response = await fetch(`${API_URL}/api/speech/token`, {
        method: 'POST',
        headers: {
          'X-Learner-Id': getSession()?.user?.id || '',
          Authorization: `Bearer ${getSession()?.token || ''}`,
        },
        signal: controller.signal,
      });
      if (tokenRequestRef.current === controller) tokenRequestRef.current = null;
      const credentials = await response.json();
      if (!response.ok) throw new Error(credentials.message || 'Could not start speech recognition.');
      if (request !== requestRef.current) return;
      const config = SDK.SpeechConfig.fromAuthorizationToken(credentials.token, credentials.region);
      config.speechRecognitionLanguage = language === 'FIL' ? 'fil-PH' : 'en-US';
      config.outputFormat = SDK.OutputFormat.Detailed;
      config.setProperty(SDK.PropertyId.SpeechServiceResponse_StablePartialResultThreshold, '1');
      config.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, '300');
      const recognizer = new SDK.SpeechRecognizer(config, SDK.AudioConfig.fromDefaultMicrophoneInput());
      recognizerRef.current = recognizer;
      if (language === 'ENG') {
        new SDK.PronunciationAssessmentConfig(text,
          SDK.PronunciationAssessmentGradingSystem.HundredMark,
          SDK.PronunciationAssessmentGranularity.Word, true).applyTo(recognizer);
      }
      recognizer.recognizing = (_, event) => {
        if (recognizerRef.current !== recognizer) return;
        if (isInactivityPaused()) return;
        if (event.result.text?.trim()) window.dispatchEvent(new Event('lira:student-activity'));
        updateReading(event.result.text || '', false);
      };
      recognizer.recognized = (_, event) => {
        if (recognizerRef.current !== recognizer) return;
        if (isInactivityPaused()) return;
        if (event.result.text?.trim()) window.dispatchEvent(new Event('lira:student-activity'));
        if (event.result.reason !== SDK.ResultReason.RecognizedSpeech) return;
        const matched = updateReading(event.result.text || '', true);
        if (matched >= words.length) {
          Promise.resolve(onFlashcardCompleted?.()).catch(() => {});
          stop(committedRef.current.incorrectWords.size
            ? 'You finished this flashcard. Words to practice are marked in purple. Tap the microphone to try again.'
            : 'Great job! You finished this flashcard.');
        }
      };
      recognizer.canceled = (_, event) => {
        if (recognizerRef.current !== recognizer) return;
        stop(event.reason === SDK.CancellationReason.Error
          ? 'Could not continue listening. Check microphone access and your connection, then try again.'
          : 'Microphone listening stopped. Tap the microphone to try again.');
      };
      recognizer.sessionStopped = () => {
        if (recognizerRef.current === recognizer) stop();
      };
      recognizer.startContinuousRecognitionAsync(() => {
        if (recognizerRef.current === recognizer) {
          setSpeechReady(true);
          setStatus('Microphone Listening… Read the words at your own pace.');
          firstWordReadRef.current = false;
          window.clearTimeout(firstWordTimerRef.current);
          firstWordTimerRef.current = window.setTimeout(() => {
            if (recognizerRef.current !== recognizer || firstWordReadRef.current) return;
            stop('Flashcard reading cancelled. You did not start reading in time.');
            Promise.resolve(onStartTimeout?.()).catch(() => {});
          }, 15000);
        }
      }, (error) => {
        if (recognizerRef.current === recognizer) stop(String(error || 'Could not start the reading helper.'));
      });
    } catch (error) {
      if (tokenRequestRef.current?.signal.aborted) tokenRequestRef.current = null;
      if (request !== requestRef.current) return;
      tokenRequestRef.current = null;
      stop(error?.name === 'NotAllowedError'
        ? 'Microphone access is blocked. Allow it in your browser, then try again.'
        : error.message || 'Could not start the reading helper.');
    }
  };

  const connecting = listening && !speechReady;
  const parts = String(text || '').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[^\p{L}\p{N}]+/gu) || [];
  let wordIndex = 0;
  return <>
    <p className="fs-sentence">{parts.map((part, index) => {
      if (!normalizedWord(part)) return <span key={index}>{part}</span>;
      const position = wordIndex++;
      return <span key={index} className={incorrectWords.has(position) ? 'fs-word-incorrect' : position < count ? 'fs-sentence__read' : position === count && listening && speechReady ? 'fs-word-current' : 'fs-sentence__rest'}>{part}</span>;
    })}</p>
    <button type="button" className={`fs-mic ${listening ? connecting ? 'fs-mic--connecting' : 'fs-mic--active' : ''}`} onClick={() => listening ? stop() : start()} disabled={!words.length} aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Start listening'}>🎤</button>
    <span className="fs-mic__status" role="status">{status}</span>
  </>;
}
