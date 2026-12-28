import RoundedSelect from '../../components/RoundedSelect';
import TeacherRecording from '../../components/TeacherRecording';
import React, { useState, useMemo, useRef, useEffect } from "react";
import { Heart, Pencil, MinusCircle, ChevronDown, ChevronUp, Upload, Search, X, Plus, CheckCircle2, Sparkles, FileText, ScanLine, Loader2, ArrowLeft, Lock, Eye, EyeOff, Trash2, Undo2 } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, ResponsiveContainer, Cell, Tooltip } from "recharts";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";
import { createWorker } from "tesseract.js";
import { useNavigate } from "react-router-dom";
import './TeacherDashboard.css';
import { endSession, getSession, saveSession } from "../../utils/session";
import { clearSavedPortalPage, getSavedPortalPage, savePortalPage } from "../../utils/portalPage";
import { liraAlert, showError, showWarning } from "../../utils/alerts";
import { extractCsvLastName, findCsvNameColumn } from "../../utils/csvNames";
import { storySlides } from "../../utils/storySlides";
import { splitScannedStory } from "../../utils/scannedStory";
import StoryHeatmap from "../../components/StoryHeatmap";
import ScanImageList from "../../components/ScanImageList";
import { readPdfPages, ocrLanguages } from "../../utils/pdfOcr";
import { detectFlashcardLanguage, detectStoryLanguage } from "../../utils/storyLanguage";
import { storyFeedbackIssues } from "../../utils/storyFeedback";
import { groupStoryAttempts, sortStoryAttempts } from "../../utils/storyAttemptSort";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

function countWords(str) {
  return (str || "").trim().split(/\s+/).filter(Boolean).length;
}

function ArchiveSwitch({ checked, onChange, label = "Show archived" }) {
  return <button type="button" role="switch" aria-checked={checked} onClick={onChange} className="archive-switch flex items-center gap-2 text-sm font-semibold" style={{ color: C.text }}>
    <span>{label}</span><span className="relative inline-flex h-6 w-11 rounded-full" style={{ background: checked ? C.coral : "#9CA3AF" }}><span className="absolute top-1 h-4 w-4 rounded-full bg-white" style={{ left: checked ? "24px" : "4px", transition: "left .2s" }} /></span>
  </button>;
}

// ---------- OCR a scanned/photographed page (Scan Documents) ----------
async function extractImagePages(files, onProgress, language) {
  const worker = await createWorker(ocrLanguages(language));
  try {
    const pageTexts = [];
    for (const [index, file] of files.entries()) {
      onProgress(`Scanning image ${index + 1} of ${files.length}: ${file.name}`);
      let text;
      try {
        ({ data: { text } } = await worker.recognize(file));
      } catch {
        throw new Error(`Could not scan "${file.name}". Replace or remove this image and try again.`);
      }
      const cleaned = text.replace(/[ \t]+\n/g, "\n").trim();
      if (!cleaned) throw new Error(`No readable text found in "${file.name}". Choose a clearer image and try again.`);
      pageTexts.push(cleaned);
    }
    return splitScannedStory(pageTexts);
  } finally {
    await worker.terminate();
  }
}

function removeRepeatedPdfHeader(pageTexts) {
  if (pageTexts.length < 2) return pageTexts;

  const tokenizedPages = pageTexts.map((text) => text.split(/\s+/));
  const shortestLength = Math.min(...tokenizedPages.map((tokens) => tokens.length));
  let sharedTokens = 0;
  while (
    sharedTokens < shortestLength
    && tokenizedPages.every((tokens) => tokens[sharedTokens] === tokenizedPages[0][sharedTokens])
  ) {
    sharedTokens += 1;
  }

  if (sharedTokens < 4) return pageTexts;

  const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headerPattern = new RegExp(
    `^${tokenizedPages[0].slice(0, sharedTokens).map(escapePattern).join("\\s+")}\\s*`
  );
  return pageTexts.map((text) => text.replace(headerPattern, "").trim());
}

function parseMultipleChoiceQuestions(text) {
  const questions = [];
  const questionPattern = /(\d+)\.\s+([\s\S]*?)(?=\s+\d+\.\s+|$)/g;
  let questionMatch;

  while ((questionMatch = questionPattern.exec(text)) !== null) {
    const body = questionMatch[2].trim();
    const firstOption = body.search(/\bA\)\s+/);
    if (firstOption < 0) continue;

    const question = body.slice(0, firstOption).trim();
    const optionText = body.slice(firstOption);
    const options = [];
    const optionPattern = /([A-D])\)\s+([\s\S]*?)(?=\s+[A-D]\)\s+|$)/g;
    let optionMatch;
    while ((optionMatch = optionPattern.exec(optionText)) !== null) {
      options.push(optionMatch[2].trim());
    }

    if (question && options.length >= 2) {
      questions.push({
        id: Number(questionMatch[1]),
        question,
        options,
        correct: null,
      });
    }
  }
  return questions;
}

function splitPdfStoryAndQuestions(pageTexts) {
  const cleanedPages = removeRepeatedPdfHeader(pageTexts);
  const markerPattern = /\b(?:MGA\s+TANONG|QUESTIONS?)\b/i;
  const questionStartPage = cleanedPages.findIndex((text) => markerPattern.test(text));

  if (questionStartPage < 0) {
    return {
      pages: cleanedPages.map((text, index) => ({ id: index + 1, text })),
      questions: [],
    };
  }

  const markerMatch = cleanedPages[questionStartPage].match(markerPattern);
  const markerIndex = markerMatch?.index ?? cleanedPages[questionStartPage].length;
  const storyTextSections = [
    ...cleanedPages.slice(0, questionStartPage),
    cleanedPages[questionStartPage].slice(0, markerIndex).trim(),
  ].filter(Boolean);
  if (storyTextSections.length) storyTextSections[0] = storyTextSections[0]
    .replace(/^[\s\S]*?\bStory by\b[^\n]*(?:\n\s*\n|$)/i, "")
    .trim();
  const storyParagraphs = storyTextSections
    .flatMap((text) => text.split(/\n\s*\n/))
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const questionText = [
    cleanedPages[questionStartPage].slice(markerIndex + (markerMatch?.[0].length ?? 0)),
    ...cleanedPages.slice(questionStartPage + 1),
  ].join(" ");

  return {
    pages: storyParagraphs.map((text, index) => ({ id: index + 1, text })),
    questions: parseMultipleChoiceQuestions(questionText),
  };
}

function extractPdfPageText(content) {
  const lines = [];
  for (const item of content.items) {
    const value = "str" in item ? item.str.trim() : "";
    if (!value || !item.transform) continue;
    const y = item.transform[5];
    const currentLine = lines.at(-1);
    if (currentLine && Math.abs(currentLine.y - y) < 1) {
      currentLine.text = `${currentLine.text} ${value}`.replace(/\s+/g, " ").trim();
    } else {
      lines.push({ y, text: value });
    }
  }

  const ordinaryGaps = lines
    .slice(1)
    .map((line, index) => Math.abs(lines[index].y - line.y))
    .filter((gap) => gap > 1 && gap < 24)
    .sort((a, b) => a - b);
  const lineHeight = ordinaryGaps[Math.floor(ordinaryGaps.length / 2)] || 16;

  return lines.map((line, index) => {
    if (index === lines.length - 1) return line.text;
    const gap = Math.abs(line.y - lines[index + 1].y);
    return `${line.text}${gap > lineHeight * 1.45 ? "\n\n" : " "}`;
  }).join("").trim();
}

async function extractPdfPages(file, onProgress, language) {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  try {
    const pdf = await loadingTask.promise;
    const pageTexts = await readPdfPages(pdf, { extractText: extractPdfPageText, createWorker, onProgress, language });
    const scanned = splitScannedStory(pageTexts);
    // Retain the existing parser for selectable PDFs whose lines are flattened.
    const extracted = scanned.questions.length ? scanned : splitPdfStoryAndQuestions(scanned.pages.map((page) => page.text));
    return {
      ...extracted,
      title: scanned.title,
      pages: storySlides(extracted.pages).map((text, index) => ({ id: index + 1, text })),
    };
  } finally {
    await loadingTask.destroy();
  }
}

function isPdfFile(file) {
  return Boolean(file) && (file.type === "application/pdf" || /\.pdf$/i.test(file.name));
}

function prepareCoverImage(file) {
  return new Promise((resolve, reject) => {
    if (!file?.type.startsWith("image/")) {
      reject(new Error("Please choose a JPG, PNG, or WebP image."));
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error("Please choose an image smaller than 8 MB."));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The selected image could not be read."));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("The selected image could not be opened."));
      image.onload = () => {
        const maxWidth = 900;
        const maxHeight = 1080;
        const scale = Math.min(1, maxWidth / image.width, maxHeight / image.height);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/webp", 0.86));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

const C = {
  cream: "#FBF6EC",
  sidebarTop: "#F9EAE1",
  sidebarBottom: "#F2BEC2",
  cardBg: "#FFFFFF",
  cardBorder: "#F0E6DB",
  text: "#4A4A4A",
  textMuted: "#8C8C86",
  coral: "#E2938C",
  coralDark: "#D97F76",
  activeText: "#BD7A45",
  activePill: "#F6E6DE",
  low: "#EDDB98",
  lowText: "#8A6E1F",
  gradeReady: "#8FCB91",
  gradeReadyText: "#245C2B",
  lightRefresher: "#EDDB98",
  lightRefresherText: "#6F5919",
  moderateRefresher: "#F3B86B",
  moderateRefresherText: "#75400F",
  fullRefresher: "#C54034",
  moderate: "#F3B86B",
  moderateText: "#8A4E17",
  high: "#C54034",
  noData: "#D8D5CE",
  noDataText: "#68645D",
  highRowBg: "#F3D9D4",
  warningBg: "#E9B8AF",
  dropzoneBg: "#CDEEF5",
  dropzoneBorder: "#8FCFE0",
  blueDot: "#8FCFE0",
  easyBorder: "#9FD8E6",
  easyPill: "#CDEEF5",
  easyText: "#2E7791",
  mediumBorder: "#E59778",
  mediumPill: "#FFCAB4",
  mediumText: "#9A4E22",
  hardBorder: "#5F7F62",
  hardPill: "#A8D5BA",
  hardText: "#2E5A38",
};

const API_URL = import.meta.env.VITE_API_URL || "";

async function apiErrorMessage(response, fallbackMessage) {
  const responseText = await response.text();
  try {
    return JSON.parse(responseText).message || fallbackMessage;
  } catch {
    return `${fallbackMessage} The API returned HTML instead of JSON. Make sure the backend is running at ${API_URL}.`;
  }
}

function parseCsvLine(line) {
  const values = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"' && quoted && line[index + 1] === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      values.push(value.trim());
      value = "";
    } else {
      value += character;
    }
  }
  values.push(value.trim());
  return values;
}

function csvHeaderKey(value) {
  return String(value || "").replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z]/g, "");
}

function formatStudentName(value) {
  const name = String(value || "").trim().toLocaleLowerCase();
  return name ? `${name.charAt(0).toLocaleUpperCase()}${name.slice(1)}` : "";
}

function averageReadingAccuracy(results) {
  const assessed = results.filter((result) => result.selectedForAverage && result.readingAccuracy != null);
  return assessed.length ? Math.round(assessed.reduce((sum, result) => sum + result.readingAccuracy, 0) / assessed.length) : null;
}

const ARCHIVE_REASONS = [
  "Problems at Home",
  "Lack of Money",
  "Lack of Interest in Going to School",
  "Moving to Another School",
  "Being Sick or Not Feeling Well",
  "Problems with Classmates",
  "Difficulty with Schoolwork",
  "Lack of Parental or Guardian Support",
  "Problems Getting to School",
  "Other Reasons",
];

function learnerToStudent(learner) {
  const result = learner.latestStoryResult;
  const storyResults = (learner.storyResults || []).map((storyResult) => ({
    id: storyResult._id,
    recordingSegmentCount: storyResult.recordingSegmentCount || 0,
    storyId: storyResult.storyId,
    storyTitle: storyResult.storyTitle,
    readingWordStats: storyResult.readingWordStats || [],
    readingWpm: storyResult.readingWpm ?? null,
    readingCompleted: storyResult.readingCompleted !== false,
    readingAccuracy: storyResult.readingAccuracy ?? null,
    score: storyResult.score,
    total: storyResult.total,
    percentage: storyResult.total ? Math.round((storyResult.score / storyResult.total) * 100) : 0,
    completedAt: storyResult.createdAt,
    selectedForAverage: storyResult.selectedForAverage !== false,
  }));
  const selectedResults = storyResults.filter((storyResult) => storyResult.selectedForAverage);
  const pointsEarned = selectedResults.reduce((sum, storyResult) => sum + storyResult.score, 0);
  const pointsPossible = selectedResults.reduce((sum, storyResult) => sum + storyResult.total, 0);
  const accuracy = pointsPossible ? Math.round((pointsEarned / pointsPossible) * 100) : null;
  return {
    id: learner._id,
    lrn: learner.lrn || "",
    lastName: learner.lastName,
    displayName: learner.lastName,
    section: learner.section,
    archiveReason: learner.archiveReason || "",
    readingStartStatus: learner.readingStartStatus || null,
    readingStartStatusAt: learner.readingStartStatusAt || null,
    beginningReaderResult: learner.beginningReaderResult || null,
    sectionArchived: learner.sectionArchived === true,
    wpm: storyResults.find((attempt) => attempt.readingWpm != null)?.readingWpm ?? null,
    accuracy,
    readingAccuracy: averageReadingAccuracy(storyResults),
    historyDate: result?.createdAt ? new Date(result.createdAt).toLocaleDateString() : "--",
    storyResults,
    hasReadingData: storyResults.length > 0,
    expanded: false,
  };
}

// Grading System
function levelForReadingAccuracy(value) {
  if (value == null) return null;
  if (value >= 90) return "gradeReady";
  if (value >= 80) return "lightRefresher";
  if (value >= 65) return "moderateRefresher";
  return "fullRefresher";
}

function levelForComprehension(value) {
  if (value == null) return null;
  if (value >= 80) return "gradeReady";
  if (value >= 70) return "lightRefresher";
  if (value >= 60) return "moderateRefresher";
  return "fullRefresher";
}

function levelForWpm(value) {
  if (value == null) return null;
  if (value >= 60) return "gradeReady";
  if (value >= 45) return "lightRefresher";
  if (value >= 30) return "moderateRefresher";
  return "fullRefresher";
}

const RISK_LEVEL_VALUE = {
  fullRefresher: 1,
  moderateRefresher: 2,
  lightRefresher: 3,
  gradeReady: 4,
};

const RISK_VALUE_LEVEL = {
  1: "fullRefresher",
  2: "moderateRefresher",
  3: "lightRefresher",
  4: "gradeReady",
};

function riskOf(student) {
  if (student.hasReadingData === false) return "noData";

  // CRLA framework: a matching pair decides the level. When all three
  // measures differ, average their categorical levels (FR=1, MR=2, LR=3,
  // GR=4) and use the nearest resulting level.
  const levels = [
    levelForReadingAccuracy(student.readingAccuracy),
    levelForComprehension(student.accuracy),
    levelForWpm(student.wpm),
  ].filter(Boolean);
  if (!levels.length) return "noData";

  const matchingLevel = levels.find((level) => levels.filter((item) => item === level).length >= 2);
  if (matchingLevel) return matchingLevel;
  const averageLevel = levels.reduce((sum, level) => sum + RISK_LEVEL_VALUE[level], 0) / levels.length;
  return RISK_VALUE_LEVEL[Math.round(averageLevel)];
}

function belowGradeReadyCriteria(student) {
  return [
    { label: "reading accuracy", value: student.readingAccuracy, suffix: "%", level: levelForReadingAccuracy(student.readingAccuracy) },
    { label: "comprehension", value: student.accuracy, suffix: "%", level: levelForComprehension(student.accuracy) },
    { label: "reading fluency", value: student.wpm, suffix: " WPM", level: levelForWpm(student.wpm) },
  ].filter((criterion) => criterion.value != null && criterion.level !== "gradeReady");
}

// Overall risk is useful for grouping learners, but it can hide a weakness
// when two stronger measures agree. Build the report comment from each
// available measure so that, for example, strong accuracy and pace do not
// mask low comprehension.
const beginningReaderLetters = (result) => result.version === 2
  ? ["m", "s", "f", "n", "l", "a", "e", "i", "o", "u"]
  : ["m", "s", "f", "n", "l", "r", "v", "z", "w", "h"];

function beginningReaderRecommendation(result) {
  if (result.score === 0) return "Provide one-on-one support with letter names and sounds. Demonstrate a few letters at a time, check that the learner can hear the prompts, and reassess when ready. All ten letter sounds need review.";
  const letters = beginningReaderLetters(result);
  if (!Array.isArray(result.answers) || result.answers.length !== letters.length) return "Review letter sounds with the learner and practice identifying letters. Individual answers were not saved for this attempt.";
  const missed = letters.filter((letter, index) => result.answers[index] !== letter);
  return missed.length ? `Practice identifying these letter sounds: ${missed.join(", ")}.` : "Continue practicing letter sounds and introduce simple word reading with teacher support.";
}

function recommendationFor(student) {
  if (student.beginningReaderResult && student.hasReadingData === false) {
    return `Beginning-reader check: ${student.beginningReaderResult.score}/10. ${beginningReaderRecommendation(student.beginningReaderResult)}`;
  }
  if (student.hasReadingData === false) {
    return "Record a reading and comprehension assessment.";
  }

  const { accuracy: comprehension, readingAccuracy, wpm } = student;

  const supportCriteria = belowGradeReadyCriteria(student);
  if (supportCriteria.length) {
    const areas = supportCriteria
      .map(({ label, value, suffix }) => `${label} (${value}${suffix})`)
      .join(" and ");
    const isOverallGradeReady = riskOf(student) === "gradeReady";
    const prefix = isOverallGradeReady
      ? "Overall Grade Ready; continue targeted practice in"
      : "Provide targeted support in";
    return `${prefix} ${areas}, which ${supportCriteria.length === 1 ? "remains" : "remain"} below the Grade Ready benchmark.`;
  }

  if (comprehension == null) {
    return "Assess comprehension to identify the learner's next reading goal.";
  }

  if (comprehension < 60) {
    return `Prioritize comprehension support (${comprehension}%): reread short passages and discuss key details and main ideas.`;
  }

  if (comprehension < 70) {
    return `Strengthen comprehension (${comprehension}%): use guided questions about the main idea, details, and inferences.`;
  }

  if (readingAccuracy != null && readingAccuracy < 65) {
    return `Build word-reading accuracy (${readingAccuracy}%): practice decoding and rereading familiar passages.`;
  }

  if (wpm != null && wpm < 30) {
    return `Build reading fluency (${wpm} WPM): use short, supported repeated-reading practice.`;
  }

  if (readingAccuracy != null && readingAccuracy < 80) {
    return `Continue targeted word-reading practice to improve accuracy (${readingAccuracy}%).`;
  }

  if (wpm != null && wpm < 45) {
    return `Continue guided repeated reading to improve fluency (${wpm} WPM).`;
  }

  if (comprehension < 80) {
    return `Maintain reading practice and review comprehension strategies (${comprehension}%).`;
  }

  return "Maintain regular reading practice and extend learning with deeper comprehension questions.";
}
const riskLabel = {
  gradeReady: "Grade Ready (GR)",
  lightRefresher: "Light Refresher (LR)",
  moderateRefresher: "Moderate Refresher (MR)",
  fullRefresher: "Full Refresher (FR)",
  noData: "No Data",
};
const riskColor = {
  gradeReady: C.gradeReady,
  lightRefresher: C.lightRefresher,
  moderateRefresher: C.moderateRefresher,
  fullRefresher: C.fullRefresher,
  noData: C.noData,
};
const riskText = {
  gradeReady: C.gradeReadyText,
  lightRefresher: C.lightRefresherText,
  moderateRefresher: C.moderateRefresherText,
  fullRefresher: "#FFFFFF",
  noData: C.noDataText,
};

const CAT_META = {
  easy: { label: "Easy", border: C.easyBorder, pill: C.easyPill, text: C.easyText, heart: C.easyBorder },
  medium: { label: "Medium", border: C.mediumBorder, pill: C.mediumPill, text: C.mediumText, heart: C.mediumBorder },
  hard: { label: "Hard", border: C.hardBorder, pill: C.hardPill, text: C.hardText, heart: C.hardBorder },
};

function Logo() {
  return (
    <div className="flex items-center">
      <svg
        width="345"
        height="100"
        viewBox="0 0 345 100"
        xmlns="http://www.w3.org/2000/svg"
      >
        <ellipse cx="70" cy="50" rx="63" ry="47" fill="#F7F3E6" />
        <path
          d="M70 13 C45 12 25 28 25 51 C25 76 42 91 69 91 C78 91 83 88 84 84 L84 32 C82 21 77 15 70 13 Z"
          fill="#9DD8E7"
        />
        <path
          d="M84 32 C89 20 99 14 113 15 C132 16 144 31 143 50 C143 75 126 91 102 91 C94 91 88 89 84 84 Z"
          fill="#F3DE91"
        />
        <path
          d="M84 51 C83 39 82 28 78 22 C75 18 72 16 69 14"
          fill="none"
          stroke="#73A95B"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M77 22 C69 21 62 15 61 9 C70 8 78 12 82 18 C82 20 80 22 77 22 Z"
          fill="#75B45F"
        />
        <circle cx="88" cy="10" r="5" fill="#F2B17A" />
        <circle cx="84" cy="17" r="2.2" fill="#F2B17A" />
        <text
          x="118"
          y="65"
          fontFamily="Arial, Helvetica, sans-serif"
          fontSize="50"
          fontWeight="600"
          letterSpacing="-"
          fill="#4C6949"
        >
          LIRA
        </text>
      </svg>
    </div>
  );
}

function NavItem({ label, active, onClick }) {
  return (
    <button
      onClick={onClick}
      className="w-full text-center px-5 py-3 rounded-xl mb-2 font-medium transition-colors"
      style={{
        background: active ? C.activePill : "transparent",
        color: active ? C.activeText : C.text,
      }}
    >
      {label}
    </button>
  );
}

function SectionSelect({ sections, selectedSection, onChange }) {
  return <RoundedSelect label="Section" hideLabel value={selectedSection} onChange={onChange}
    options={sections.map(section => ({ value: section, label: section }))} />;
}

function Sidebar({ page, setPage, onLogout }) {
  return (
    <div
      className="w-56 shrink-0 flex flex-col justify-between px-4 py-6"
      style={{
        background: `linear-gradient(180deg, ${C.sidebarTop} 0%, ${C.sidebarBottom} 100%)`,
        minHeight: "100%",
      }}
    >
      <div>
        <div className="mb-8"><Logo /></div>
        <NavItem label="Dashboard" active={page === "dashboard"} onClick={() => setPage("dashboard")} />
        <NavItem label="Students" active={page === "students"} onClick={() => setPage("students")} />
        <NavItem label="Flashcards" active={page === "flashcards"} onClick={() => setPage("flashcards")} />
        <NavItem label="Stories" active={page === "stories"} onClick={() => setPage("stories")} />
      </div>
      <button className="w-full text-center px-5 py-2 font-medium" style={{ color: "#C0504D" }} onClick={onLogout}>
        ↩ Logout
      </button>
    </div>
  );
}

function StatCard({ value, dotColor, label }) {
  return (
    <div
      className="rounded-2xl px-5 py-4 flex-1 dashboard-risk-stat"
      style={{ background: C.cardBg, border: `1px solid ${C.cardBorder}` }}
    >
      <div className="dashboard-risk-stat-number flex items-center gap-2">
        <span className="text-2xl font-bold" style={{ color: C.text }}>{value}</span>
        <span
          className="w-3 h-3 rounded-full inline-block"
          style={{ background: dotColor }}
        />
      </div>

      <div
        className="dashboard-risk-stat-label text-sm mt-1"
        style={{ color: C.textMuted }}
      >
        {label}
      </div>
    </div>
  );
}

// ---------- Dashboard page ----------
function Dashboard({
  students,
  sections,
  sectionName,
  onSectionChange,
  currentTeacher,
}) {
  const sessionName = [
    currentTeacher?.firstName,
    currentTeacher?.lastName,
  ]
    .filter(Boolean)
    .join(" ");

  const sessionTitle =
    currentTeacher?.title ||
    currentTeacher?.honorific ||
    "Teacher";

  const [name, setName] = useState(sessionName);
  const [title, setTitle] = useState(sessionTitle);

  const teacherEmail = currentTeacher?.email || "";

  const [savingProfile, setSavingProfile] = useState(false);

  const [showPassword, setShowPassword] = useState(false);

  const [visiblePasswords, setVisiblePasswords] = useState({
    current: false,
    next: false,
    confirm: false,
  });

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [passwordMessage, setPasswordMessage] = useState("");
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);


  // ---------------------------------------------------------
  // Keep profile information synced with the current teacher
  // ---------------------------------------------------------

  useEffect(() => {
    setName(sessionName);
    setTitle(sessionTitle);
  }, [sessionName, sessionTitle]);


  // ---------------------------------------------------------
  // Dashboard statistics
  // ---------------------------------------------------------

  const total = students.length;

  const gradeReady = students.filter(
    (student) => riskOf(student) === "gradeReady"
  ).length;

  const lightRefresher = students.filter(
    (student) => riskOf(student) === "lightRefresher"
  ).length;

  const moderateRefresher = students.filter(
    (student) => riskOf(student) === "moderateRefresher"
  ).length;

  const fullRefresher = students.filter(
    (student) => riskOf(student) === "fullRefresher"
  ).length;

  const noData = students.filter(
    (student) => riskOf(student) === "noData"
  ).length;


  // ---------------------------------------------------------
  // Missing assessments stay null, distinct from a real 0% score.
  const chartData = useMemo(() => students.map((student) => ({
    id: student.id,
    name: student.lastName,
    fullName: student.displayName || student.lastName,
    score: riskOf(student) === "noData" ? null : student.accuracy,
    category: riskOf(student),
  })), [students]);


  // ---------------------------------------------------------
  // Chart availability
  // ---------------------------------------------------------



  const hasChartData = chartData.some((student) => student.score != null);


  // ---------------------------------------------------------
  // Close password modal
  // ---------------------------------------------------------

  const closePasswordModal = () => {
    setShowPassword(false);

    setVisiblePasswords({
      current: false,
      next: false,
      confirm: false,
    });

    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordMessage("");
    setPasswordSuccess(false);
  };


  // ---------------------------------------------------------
  // Save teacher profile
  // ---------------------------------------------------------

  const handleSaveChanges = async () => {
    const cleanName = name
      .trim()
      .replace(/\s+/g, " ");

    if (!cleanName) {
      await showWarning(
        "Please enter your name.",
        "Name is required"
      );
      return;
    }

    if (!currentTeacher?.id) {
      await showError(
        "Your teacher session could not be found. Please sign in again."
      );
      return;
    }

    try {
      setSavingProfile(true);

      const response = await fetch(
        `${API_URL}/api/teachers/profile`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-Teacher-Id": currentTeacher.id,
          },
          body: JSON.stringify({
            name: cleanName,
            title,
          }),
        }
      );

      if (!response.ok) {
        throw new Error(
          await apiErrorMessage(
            response,
            "Could not save teacher information."
          )
        );
      }

      const data = await response.json();

      setName(
        [
          data.teacher?.firstName,
          data.teacher?.lastName,
        ]
          .filter(Boolean)
          .join(" ") || cleanName
      );

      setTitle(
        data.teacher?.title || title
      );

      if (data.teacher) {
        saveSession({
          ...getSession(),
          role: "teacher",
          user: data.teacher,
        });
      }

      await liraAlert.fire({
        icon: "success",
        title: "Teacher information saved",
        text: "Your profile changes have been saved successfully.",
        confirmButtonText: "OK",
      });
    } catch (requestError) {
      await showError(requestError.message);
    } finally {
      setSavingProfile(false);
    }
  };


  // ---------------------------------------------------------
  // Change password
  // ---------------------------------------------------------

  const handlePasswordChange = async () => {
    setPasswordMessage("");
    setPasswordSuccess(false);

    if (
      !currentPassword ||
      !newPassword ||
      !confirmPassword
    ) {
      setPasswordMessage(
        "Please complete all password fields."
      );
      return;
    }

    if (newPassword.length < 8) {
      setPasswordMessage(
        "New password must be at least 8 characters."
      );
      return;
    }

    if (!/[A-Z]/.test(newPassword)) {
      setPasswordMessage(
        "New password must contain at least 1 uppercase letter."
      );
      return;
    }

    if (!/[a-z]/.test(newPassword)) {
      setPasswordMessage(
        "New password must contain at least 1 lowercase letter."
      );
      return;
    }

    if (!/[0-9]/.test(newPassword)) {
      setPasswordMessage(
        "New password must contain at least 1 number."
      );
      return;
    }

    if (
      !/[!@#$%^&*(),.?":{}|<>]/.test(
        newPassword
      )
    ) {
      setPasswordMessage(
        "New password must contain at least 1 special character."
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordMessage(
        "New password and confirmation password do not match."
      );
      return;
    }

    if (currentPassword === newPassword) {
      setPasswordMessage(
        "New password must be different from your current password."
      );
      return;
    }

    if (!currentTeacher?.id) {
      setPasswordMessage(
        "Your teacher session could not be found. Please sign in again."
      );
      return;
    }

    try {
      setPasswordLoading(true);

      const response = await fetch(
        `${API_URL}/api/teachers/change-password`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-Teacher-Id": currentTeacher.id,
          },
          body: JSON.stringify({
            currentPassword,
            newPassword,
            confirmPassword,
          }),
        }
      );

      if (!response.ok) {
        setPasswordMessage(
          await apiErrorMessage(
            response,
            "Could not change password."
          )
        );
        return;
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");

      setPasswordMessage("");
      setPasswordSuccess(false);

      setVisiblePasswords({
        current: false,
        next: false,
        confirm: false,
      });

      setShowPassword(false);

      await liraAlert.fire({
        icon: "success",
        title: "Password changed successfully",
        text: "You can now use your new password the next time you sign in.",
        confirmButtonText: "OK",
      });
    } catch {
      setPasswordMessage(
        "Something went wrong. Please try again."
      );
    } finally {
      setPasswordLoading(false);
    }
  };


  // ---------------------------------------------------------
  // Dashboard
  // ---------------------------------------------------------

  return (
    <div className="dashboard-clean">

      {/* =====================================================
          HEADER
      ===================================================== */}

      <div className="dashboard-header">

        <div className="dashboard-greeting-block">
          <div className="dashboard-greeting-line">
            <h1
              className="text-3xl font-bold"
              style={{ color: C.text }}
            >
              Good morning, {title} {name || sessionName}!
            </h1>

            <img
              src="/UI_Designs/ANIMALS/mascot_owl.svg"
              alt="Owl"
              className="dashboard-owl"
            />
          </div>

          <p
            className="text-sm mt-1"
            style={{ color: C.textMuted }}
          >
            School Year 2026–2027
          </p>
        </div>

      </div>


      {/* =====================================================
          MAIN DASHBOARD
      ===================================================== */}

      <div className="dashboard-main-grid">

        {/* =====================================================
            TOP OVERVIEW ROW
        ===================================================== */}

        <div className="dashboard-overview-row">

        {/* ===================================================
            PROFILE
        =================================================== */}

        <section className="dashboard-profile">

          <div className="dashboard-profile-field">

            <label>
              Name <span>*</span>
            </label>

            <input
              type="text"
              value={name}
              maxLength={100}
              onChange={(event) =>
                setName(event.target.value)
              }
            />

            <div className="dashboard-email">

              <span>✉</span>

              <span title={teacherEmail}>
                {teacherEmail ||
                  "No email available"}
              </span>

            </div>

          </div>


          <div className="dashboard-profile-field">

            <label>
              Address me as: <span>*</span>
            </label>

            <RoundedSelect label="Address me as" hideLabel value={title} onChange={setTitle}
              options={['Teacher', 'Ms.', 'Mrs.', 'Mr.'].map(value => ({ value, label: value }))} />


            <button
              type="button"
              className="dashboard-change-password"
              onClick={() => {
                setPasswordMessage("");
                setPasswordSuccess(false);
                setShowPassword(true);
              }}
            >
              Change Password
            </button>

          </div>


          <div className="dashboard-save-wrapper">

            <button
              type="button"
              className="dashboard-save"
              onClick={handleSaveChanges}
              disabled={savingProfile}
            >
              {savingProfile
                ? "Saving..."
                : "Save Changes"}
            </button>

          </div>

        </section>

          {/* =================================================
              OVERVIEW METRICS — 3 COLUMNS x 2 ROWS
          ================================================= */}

          <section className="dashboard-metrics-card" aria-label="Dashboard overview metrics">

            <div className="dashboard-metrics-grid">

              <div className="dashboard-stat">
                <div className="dashboard-stat-number">
                  <span>{sections.length}</span>
                  <Heart
                    size={18}
                    fill="#7FAE6C"
                    color="#7FAE6C"
                  />
                </div>
                <div className="dashboard-stat-label">
                  Total sections
                </div>
              </div>

              <div className="dashboard-stat">
                <div className="dashboard-stat-number">
                  <span>{total}</span>
                  <span
                    className="dashboard-stat-dot"
                    style={{ background: C.blueDot }}
                  />
                </div>
                <div className="dashboard-stat-label">
                  Total learners
                </div>
              </div>

              <StatCard
                value={gradeReady}
                dotColor={C.gradeReady}
                label="Grade Ready"
              />

              <StatCard
                value={lightRefresher}
                dotColor={C.lightRefresher}
                label="Light Refresher"
              />

              <StatCard
                value={moderateRefresher}
                dotColor={C.moderateRefresher}
                label="Moderate Refresher"
              />

              <StatCard
                value={fullRefresher}
                dotColor={C.fullRefresher}
                label="Full Refresher"
              />

              <StatCard
                value={noData}
                dotColor={C.noData}
                label="No Data"
              />

            </div>

          </section>

        </div>


        {/* =====================================================
            LARGE BOTTOM HEATMAP / CHART ROW
        ===================================================== */}

<div className="dashboard-bottom">


            {/* =================================================
                RISK BREAKDOWN
            ================================================= */}

            <section className="dashboard-bottom-card dashboard-risk-breakdown">

              <h2 className="text-sm font-semibold" style={{ color: C.text }}>Learner Comprehension Scores</h2>
              <p className="text-xs mt-1 mb-3" style={{ color: C.textMuted }}>Average comprehension score from selected story assessments</p>
              {/* Legend INSIDE the chart card */}

              <div className="dashboard-risk-legend">

                <span>
                  <i
                    style={{
                      background: C.gradeReady,
                    }}
                  />
                  Grade Ready
                </span>

                <span>
                  <i
                    style={{
                      background: C.lightRefresher,
                    }}
                  />
                  Light Refresher
                </span>

                <span>
                  <i
                    style={{
                      background: C.moderateRefresher,
                    }}
                  />
                  Moderate Refresher
                </span>

                <span>
                  <i
                    style={{
                      background: C.fullRefresher,
                    }}
                  />
                  Full Refresher
                </span>

                <span>
                  <i
                    style={{
                      background: C.noData,
                    }}
                  />
                  No Data
                </span>

              </div>


              {hasChartData ? (

                <div className="dashboard-chart-wrapper">
                  <div
                    className="dashboard-chart-canvas"
                    style={{ minWidth: Math.max(420, chartData.length * 75) }}
                  >

                  <ResponsiveContainer
                    width="100%"
                    height="100%"
                  >

                    <BarChart
                      data={chartData}
                      margin={{
                        top: 10,
                        right: 10,
                        left: -20,
                        bottom: 20,
                      }}
                    >

                      <CartesianGrid
                        vertical={false}
                        stroke="#F0E6DB"
                      />

                      <XAxis
                        dataKey="id"
                        interval={0}
                        tick={({ x, y, payload }) => {
                          const learner = chartData.find((entry) => entry.id === payload.value);
                          return (
                            <g transform={"translate(" + x + "," + y + ")"}>
                              <title>{learner?.fullName}: {learner?.score == null ? "No Data" : learner.score + "%"}</title>
                              <text y={14} textAnchor="middle" fontSize={9} fill={C.textMuted}>
                                {(learner?.name || "Learner").slice(0, 12)}{learner?.name?.length > 12 ? "..." : ""}
                              </text>
                              <text y={29} textAnchor="middle" fontSize={9} fill={C.textMuted}>
                                {learner?.score == null ? "No Data" : learner.score + "%"}
                              </text>
                            </g>
                          );
                        }}
                        height={50}
                      />

                      <YAxis
                        domain={[0, 100]}
                        ticks={[0, 20, 40, 60, 80, 100]}
                        tickFormatter={(value) => value + "%"}
                        allowDecimals={false}
                        tick={{
                          fontSize: 10,
                          fill: C.textMuted,
                        }}
                      />

                      <Tooltip
                        filterNull={false}
                        content={({ active, payload }) => {
                          const learner = payload?.[0]?.payload;
                          if (!active || !learner) return null;
                          return (
                            <div className="rounded-lg border bg-white p-3 shadow-sm" style={{ borderColor: C.cardBorder, color: C.text }}>
                              <div className="font-semibold">{learner.fullName}</div>
                              <div>{learner.score == null ? "No assessments yet" : "Comprehension: " + learner.score + "%"}</div>
                              <div>{riskLabel[learner.category]}</div>
                            </div>
                          );
                        }}
                      />
                      <Bar dataKey="score" name="Comprehension" maxBarSize={36} radius={[5, 5, 0, 0]}>
                        {chartData.map((learner) => (
                          <Cell key={learner.id} fill={riskColor[learner.category]} />
                        ))}
                      </Bar>

                    </BarChart>

                  </ResponsiveContainer>
                  </div>
                </div>

              ) : (

                <div className="dashboard-empty">
                  <div
                    className="dashboard-empty-title"
                    style={{ color: C.text }}
                  >
                    No Data available yet
                  </div>

                </div>

              )}

            </section>


            {/* =================================================
                STORY WORD HEATMAP
            ================================================= */}

            <StoryHeatmap students={students} sections={sections} sectionName={sectionName}
              onSectionChange={onSectionChange} teacherId={currentTeacher?.id} />

          </div>

      </div>
      {/* =====================================================
          CHANGE PASSWORD MODAL
      ===================================================== */}

      {showPassword && (

        <div className="dashboard-password-overlay">

          <div className="dashboard-password-modal">


            <div className="dashboard-password-header">

              <div>

                <h2>
                  Change Password
                </h2>

              </div>

              <button
                type="button"
                onClick={closePasswordModal}
                disabled={passwordLoading}
                className="dashboard-password-close"
                aria-label="Close password dialog"
              >
                <X size={18} />
              </button>

            </div>


            {/* Current password */}

            <label>
              Current Password
            </label>

            <div className="dashboard-password-input">

              <input
                type={
                  visiblePasswords.current
                    ? "text"
                    : "password"
                }
                value={currentPassword}
                autoComplete="current-password"
                onChange={(event) => {
                  setCurrentPassword(
                    event.target.value
                  );
                  setPasswordMessage("");
                  setPasswordSuccess(false);
                }}
              />

              <button
                type="button"
                onClick={() =>
                  setVisiblePasswords(
                    (visible) => ({
                      ...visible,
                      current:
                        !visible.current,
                    })
                  )
                }
                aria-label={
                  visiblePasswords.current
                    ? "Hide current password"
                    : "Show current password"
                }
              >
                {visiblePasswords.current
                  ? <EyeOff size={18} />
                  : <Eye size={18} />}
              </button>

            </div>


            {/* New password */}

            <label>
              New Password
            </label>

            <div className="dashboard-password-input">

              <input
                type={
                  visiblePasswords.next
                    ? "text"
                    : "password"
                }
                value={newPassword}
                autoComplete="new-password"
                onChange={(event) => {
                  setNewPassword(
                    event.target.value
                  );
                  setPasswordMessage("");
                  setPasswordSuccess(false);
                }}
              />

              <button
                type="button"
                onClick={() =>
                  setVisiblePasswords(
                    (visible) => ({
                      ...visible,
                      next:
                        !visible.next,
                    })
                  )
                }
                aria-label={
                  visiblePasswords.next
                    ? "Hide new password"
                    : "Show new password"
                }
              >
                {visiblePasswords.next
                  ? <EyeOff size={18} />
                  : <Eye size={18} />}
              </button>

            </div>


            <p className="dashboard-password-help">
              Password must be at least 8 characters and
              include 1 uppercase letter, 1 lowercase
              letter, 1 number, and 1 special character.
            </p>


            {/* Confirm password */}

            <label>
              Confirm New Password
            </label>

            <div className="dashboard-password-input">

              <input
                type={
                  visiblePasswords.confirm
                    ? "text"
                    : "password"
                }
                value={confirmPassword}
                autoComplete="new-password"
                onChange={(event) => {
                  setConfirmPassword(
                    event.target.value
                  );
                  setPasswordMessage("");
                  setPasswordSuccess(false);
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !passwordLoading
                  ) {
                    handlePasswordChange();
                  }
                }}
              />

              <button
                type="button"
                onClick={() =>
                  setVisiblePasswords(
                    (visible) => ({
                      ...visible,
                      confirm:
                        !visible.confirm,
                    })
                  )
                }
                aria-label={
                  visiblePasswords.confirm
                    ? "Hide confirmation password"
                    : "Show confirmation password"
                }
              >
                {visiblePasswords.confirm
                  ? <EyeOff size={18} />
                  : <Eye size={18} />}
              </button>

            </div>


            {passwordMessage && (

              <p
                className={`dashboard-password-message ${
                  passwordSuccess
                    ? "success"
                    : "error"
                }`}
              >
                {passwordMessage}
              </p>

            )}


            <div className="dashboard-password-actions">

              <button
                type="button"
                onClick={closePasswordModal}
                disabled={passwordLoading}
                className="dashboard-password-cancel"
              >
                Cancel
              </button>

              <button
                type="button"
                onClick={handlePasswordChange}
                disabled={passwordLoading}
                className="dashboard-password-save"
              >
                {passwordLoading
                  ? "Saving..."
                  : "Save Password"}
              </button>

            </div>

          </div>

        </div>

      )}

    </div>
  );
}

// ---------- Modals ----------
function Field({ label, children, required }) {
  return (
    <div className="mb-3">
      <label className="block text-sm font-medium mb-1" style={{ color: C.text }}>
        {label} {required && <span style={{ color: C.coralDark }}>*</span>}
      </label>
      {children}
    </div>
  );
}
const selectStyle = { border: `1px solid #D8E8D0`, background: "#F5FAF2" };

function LearnerFormModal({ mode, initial, sectionName, onCancel, onSubmit }) {
  const [lastName, setLastName] = useState(initial?.lastName || "");
  const [lrn, setLrn] = useState(initial?.lrn || "");
  const [submitting, setSubmitting] = useState(false);

  const clear = () => { setLastName(""); setLrn(""); };

  const valid = lastName.trim() && /^\d{12}$/.test(lrn);

  return (
    <div className="fixed inset-0 flex items-center justify-center z-50" style={{ background: "rgba(60,50,45,0.35)" }}>
      <div className="rounded-3xl p-7 w-[380px]" style={{ background: C.cream }}>
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2 text-xl font-bold" style={{ color: C.text }}>
            <img
              src="/UI_Designs/ANIMALS/F_Fox.png"
              alt="Fox"
              className="w-6 h-6 object-contain"
            /> {mode === "add" ? "Add Learner" : "Edit Learner"}
          </div>
          <button onClick={clear} className="text-xs px-3 py-1 rounded-full" style={{ background: C.low, color: C.lowText }}>clear</button>
        </div>

        <Field label="Type your Last Name" required>
          <input
            value={lastName}
            maxLength={50}
            onChange={(e) => {
              const value = e.target.value;
              if (/^[A-Za-zÀ-ÖØ-öø-ÿ' -]*$/.test(value)) {
                setLastName(value);
              }
            }}
            className="w-full rounded-lg px-3 py-2 outline-none"
            style={selectStyle}
          />
        </Field>

        <Field label="LRN" required>
          <input value={lrn} inputMode="numeric" maxLength={12} placeholder="12-digit LRN"
            onChange={(e) => setLrn(e.target.value.replace(/\D/g, "").slice(0, 12))}
            className="w-full rounded-lg px-3 py-2 outline-none" style={selectStyle} />
        </Field>

        <div
          className="mb-5 px-1 text-sm tracking-wide transition-all duration-300 hover:opacity-70"
          style={{ color: C.text }}
        >
          <span className="opacity-50">Section</span>
          <span className="mx-2 opacity-30">/</span>
          <strong className="font-medium">{sectionName}</strong>
        </div>

        <div className="flex gap-3 mt-5">
          <button onClick={onCancel} className="flex-1 rounded-full py-2 font-medium" style={{ border: `1px solid ${C.cardBorder}`, color: C.text }}>
            Cancel
          </button>
          <button
            disabled={!valid || submitting}
            onClick={async () => {
              if (!valid || submitting) return;
              setSubmitting(true);
              try { await onSubmit({ lrn, lastName: formatStudentName(lastName) }); }
              finally { setSubmitting(false); }
            }}
            className="flex-1 rounded-full py-2 font-semibold text-white"
            style={{ background: valid ? "#EDA751" : "#EAD9BE" }}
          >
            {mode === "add" ? "Add Learner" : "Save Edit"}
          </button>
        </div>
      </div>
    </div>
  );
}

function DeleteConfirmModal({ title = "Remove this learner?", subtitle, onCancel, onConfirm }) {
  return (
    <div className="fixed inset-0 flex items-center justify-center z-[70]" style={{ background: "rgba(60,50,45,0.35)" }}>
      <div className="rounded-3xl p-8 w-[360px] text-center" style={{ background: "#FFFFFF" }}>
        <div className="flex justify-center mb-3">
          <div className="rounded-full p-3" style={{ background: "#FBEAE8" }}>
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#C0504D" strokeWidth="2">
              <path d="M3 6h18" strokeLinecap="round" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" strokeLinecap="round" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" strokeLinecap="round" />
            </svg>
          </div>
        </div>
        <div className="text-lg font-bold" style={{ color: C.text }}>{title}</div>
        <div className="text-sm mt-1" style={{ color: C.textMuted }}>{subtitle}</div>
        <div className="flex gap-3 mt-6">
          <button onClick={onCancel} className="flex-1 rounded-full py-2 font-medium" style={{ border: `1px solid ${C.cardBorder}`, color: C.text }}>
            Cancel
          </button>
          <button onClick={onConfirm} className="flex-1 rounded-full py-2 font-semibold text-white" style={{ background: "#C0504D" }}>
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Students page ----------
const STUDENT_COLUMNS = "minmax(0, 1.4fr) minmax(0, 0.7fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.8fr)";

function StudentRow({ s, onEdit, onDelete, onToggle, onSelectScore, onRecordingDeleted, onDownloadReport }) {
  const [attemptSort, setAttemptSort] = useState({ key: "completedAt", direction: "desc" });
  const sortedAttempts = useMemo(
    () => sortStoryAttempts(s.storyResults, attemptSort.key, attemptSort.direction),
    [s.storyResults, attemptSort],
  );
  const attemptGroups = useMemo(
    () => groupStoryAttempts(sortedAttempts),
    [sortedAttempts],
  );
  const sortHeader = (key, label, centered = false) => {
    const active = attemptSort.key === key;
    const nextDirection = active && attemptSort.direction === "asc" ? "desc" : "asc";
    return (
      <button
        type="button"
        className={`flex items-center gap-1 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 ${centered ? "justify-center text-center" : "text-left"}`}
        style={key === "completedAt" ? { gridColumn: "5 / 7" } : undefined}
        onClick={() => setAttemptSort({ key, direction: nextDirection })}
        aria-label={`${label}${active ? `, sorted ${attemptSort.direction === "asc" ? "ascending" : "descending"}` : ""}. Sort ${nextDirection === "asc" ? "ascending" : "descending"}`}
        title={`Sort ${nextDirection === "asc" ? "ascending" : "descending"}`}
      >
        <span>{label}</span>
        <span aria-hidden="true">{active ? (attemptSort.direction === "asc" ? "↑" : "↓") : "↕"}</span>
      </button>
    );
  };
  const risk = riskOf(s);
  const isFullRefresher = risk === "fullRefresher";
  const storyAttemptCounts = s.storyResults.reduce((counts, result) => {
    const key = String(result.storyId);
    counts.set(key, (counts.get(key) || 0) + 1);
    return counts;
  }, new Map());
  return (
    <div className="mb-2 rounded-2xl overflow-hidden" style={{ border: `1px solid ${C.cardBorder}` }}>
      <div
        className="grid items-center px-5 py-4 cursor-pointer"
        style={{
          gridTemplateColumns: STUDENT_COLUMNS,
          background: isFullRefresher ? C.highRowBg : C.cardBg,
          color: "#000",
        }}
        onClick={() => onToggle(s.id)}
      >
        <div className="font-semibold">{s.lastName}<div className="text-xs font-normal opacity-70">LRN: {s.lrn || "--"}</div>{s.readingStartStatus === "cannot_start_reading" && <div className="mt-1 text-xs font-semibold" style={{ color: "#B94B47" }}>Flashcard not started</div>}{s.beginningReaderResult?.completedAt && <div className="mt-1 text-xs font-semibold" style={{ color: "#568da9" }}>Listening result available · expand to view</div>}</div>
        <div className="font-semibold">{s.wpm == null ? "--" : `${s.wpm} wpm`}</div>
        <div className="font-semibold text-center tabular-nums">{s.accuracy == null ? "--" : `${s.accuracy}%`}</div>
        <div className="font-semibold text-center tabular-nums">{s.readingAccuracy == null ? "--" : `${s.readingAccuracy}%`}</div>
        <div>{s.historyDate}</div>
        <div>
          <span
            className="px-3 py-1 rounded-full text-xs font-bold"
            style={{ background: riskColor[risk], color: riskText[risk] }}
          >
            {riskLabel[risk]}
          </span>
        </div>
        <div className="flex items-center gap-3 justify-end" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => onDownloadReport(s)} title={`Download report for ${s.displayName}`} aria-label={`Download report for ${s.displayName}`}><FileText size={17} color={C.coralDark} /></button>
          <button onClick={() => onEdit(s)}><Pencil size={16} color="#000" /></button>
          <button onClick={() => onDelete(s)}><MinusCircle size={18} color="#C0504D" /></button>
          <button onClick={() => onToggle(s.id)}>
            {s.expanded ? <ChevronUp size={16} color="#000" /> : <ChevronDown size={16} color="#000" />}
          </button>
        </div>
      </div>
      {s.expanded && (
        <div className="px-5 py-4 text-sm" style={{ background: isFullRefresher ? C.warningBg : "#F7F3EA", color: "#000" }}>
          {s.beginningReaderResult?.completedAt && <section className="mb-4 rounded-xl border p-4" style={{ background: "#fff", borderColor: "#c5e1ec" }} aria-label="Beginning-reader check result">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2"><h3 className="font-bold">Beginning-reader check</h3><span className="rounded-full px-3 py-1 font-bold" style={{ background: "#e1f1f8", color: "#3e718b" }}>{s.beginningReaderResult.score}/10</span></div>
            <p className="text-xs mb-3" style={{ color: "#666" }}>{s.beginningReaderResult.language === "FIL" ? "Filipino" : "English"} · {new Date(s.beginningReaderResult.completedAt).toLocaleDateString()}</p>
            <p>{beginningReaderRecommendation(s.beginningReaderResult)}</p>
            {Array.isArray(s.beginningReaderResult.answers) && s.beginningReaderResult.answers.length === beginningReaderLetters(s.beginningReaderResult).length && <p className="mt-2 text-xs" style={{ color: "#666" }}>Responses (target → selected): {beginningReaderLetters(s.beginningReaderResult).map((letter, index) => `${letter} → ${s.beginningReaderResult.answers[index]}`).join(" · ")}</p>}
          </section>}
          {!s.storyResults.length ? (
            `No story test score has been recorded for ${s.displayName} yet.`
          ) : (
            <>
              <div className="font-semibold mb-3">
                Comprehension Score: {s.accuracy == null ? "--" : `${s.accuracy}%`} using one selected attempt per story.
              </div>
              <p className="mb-3">Reading Accuracy: {s.readingAccuracy == null ? "--" : `${s.readingAccuracy}%`}. Average accuracy across selected attempts. New English and Filipino attempts use correct words divided by total story words; incorrect and skipped words lower the score. Older attempts retain their original scores. Unavailable scores appear as --.</p>
              <div className="overflow-x-auto">
                <div className="grid gap-2">
                  <div className="grid items-center py-1 text-xs font-semibold" style={{ gridTemplateColumns: STUDENT_COLUMNS }}>
                    <span>Story</span>
                    {sortHeader("readingWpm", "WPM (est.)")}
                    {sortHeader("percentage", "Comprehension Score", true)}
                    {sortHeader("readingAccuracy", "Reading Accuracy", true)}
                    {sortHeader("completedAt", "Completed")}
                    <span className="text-center">Selection</span>
                  </div>
                {attemptGroups.map((group) => (
                  <React.Fragment key={group.key}>
                    <h3 className="font-semibold rounded-lg px-3 py-2 mt-2" style={{ background: C.activePill }}>
                      {group.title} <span className="font-normal">({group.attempts.length} {group.attempts.length === 1 ? "attempt" : "attempts"})</span>
                    </h3>
                {group.attempts.map((storyResult) => (
                  <div
                    key={storyResult.id}
                    className="rounded-lg py-2 px-3"
                    style={{
                      display: "grid",
                      gridTemplateColumns: STUDENT_COLUMNS,
                      alignItems: "center",
                      background: storyResult.selectedForAverage ? C.cream : "transparent",
                    }}
                  >
                    <span className="pr-2 break-words">{storyResult.storyTitle}</span>
                    <span className="tabular-nums">{storyResult.readingWpm ?? "--"}</span>
                    <strong className="rounded-md px-2 py-1 text-center tabular-nums" style={{ background: storyResult.selectedForAverage ? C.low : "transparent" }}>{storyResult.total > 0 ? `${storyResult.score}/${storyResult.total} (${storyResult.percentage}%)` : "No quiz"}</strong>
                    <strong className="text-center tabular-nums">{storyResult.readingAccuracy == null ? "--" : `${storyResult.readingAccuracy}%`}</strong>
                    <span style={{ gridColumn: "5 / 7" }}>{new Date(storyResult.completedAt).toLocaleString()}</span>
                    {storyAttemptCounts.get(String(storyResult.storyId)) > 1 ? (
                      <button
                        type="button"
                        className="rounded-full px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:cursor-default"
                        style={{ background: storyResult.selectedForAverage ? C.activePill : C.coralDark, color: storyResult.selectedForAverage ? "#000" : "#fff" }}
                        disabled={storyResult.selectedForAverage}
                        aria-pressed={Boolean(storyResult.selectedForAverage)}
                        onClick={() => onSelectScore(s.id, storyResult.id, storyResult.storyId)}
                        aria-label={`${storyResult.selectedForAverage ? "Selected" : "Select"} ${new Date(storyResult.completedAt).toLocaleString()} attempt of ${storyResult.storyTitle} for the average`}
                      >
                        {storyResult.selectedForAverage ? "Selected" : "Select"}
                      </button>
                    ) : <span aria-hidden="true" />}
                    <div style={{ gridColumn: "1 / -1", marginTop: 8 }}>
                      <TeacherRecording resultId={storyResult.id} count={storyResult.recordingSegmentCount} onDeleted={() => onRecordingDeleted(s.id, storyResult.id)} />
                    </div>
                  </div>
                ))}
                  </React.Fragment>
                ))}
              </div>
              </div>
              {isFullRefresher && <div className="mt-3">This learner needs a full refresher. Consider reviewing the stories together and revisiting the missed comprehension skills.</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Students({ students, setStudents, sections, sectionName, onSectionChange, onSectionDeleted, loading, error, onRefresh, currentTeacher }) {
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [archivedStudents, setArchivedStudents] = useState([]);
  const [showArchivedSections, setShowArchivedSections] = useState(false);
  const [archivedSections, setArchivedSections] = useState([]);
  const [modal, setModal] = useState(null);
  const fileRef = useRef(null);
  const importingRef = useRef(false);
  const reportRef = useRef(null);

  const filtered = students.filter((s) => s.displayName.toLowerCase().includes(search.toLowerCase()));

  const toggle = (id) => setStudents((prev) => prev.map((s) => (s.id === id ? { ...s, expanded: !s.expanded } : s)));

  const selectScoreForAverage = async (learnerId, resultId, storyId) => {
    try {
      const response = await fetch(`${API_URL}/api/story-results/${resultId}/select-for-average`, {
        method: "PATCH",
        headers: { "X-Teacher-Id": currentTeacher?.id || "" },
      });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update the selected score."));

      setStudents((previous) => previous.map((student) => {
        if (student.id !== learnerId) return student;
        const storyResults = student.storyResults.map((result) =>
          String(result.storyId) === String(storyId)
            ? { ...result, selectedForAverage: result.id === resultId }
            : result
        );
        const selectedResults = storyResults.filter((result) => result.selectedForAverage);
        const pointsEarned = selectedResults.reduce((sum, result) => sum + result.score, 0);
        const pointsPossible = selectedResults.reduce((sum, result) => sum + result.total, 0);
        return { ...student, storyResults, readingAccuracy: averageReadingAccuracy(storyResults), accuracy: pointsPossible ? Math.round((pointsEarned / pointsPossible) * 100) : null };
      }));
    } catch (requestError) {
      await showError(requestError.message);
    }
  };

  const saveLearner = async (data, id) => {
    const payload = {
      lastName: data.lastName,
      lrn: data.lrn,
      section: data.section || sectionName,
    };
    const response = await fetch(`${API_URL}/api/learners${id ? `/${id}` : ""}`, {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json", "X-Teacher-Id": currentTeacher?.id || "" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const failure = await response.json();
      throw new Error(failure.message || "Could not save learner.");
    }
    return learnerToStudent(await response.json());
  };

  const addLearner = async (data) => {
    try {
      const lastName = data.lastName?.trim();

      if (!lastName) {
        await showWarning("Please enter the learner's surname.");
        return;
      }

      if (!/^[A-Za-zÀ-ÖØ-öø-ÿ]+(?:[ '-][A-Za-zÀ-ÖØ-öø-ÿ]+)*$/.test(lastName)) {
        await showWarning("Letters, spaces, apostrophes, and hyphens are allowed.", "Please enter a valid surname");
        return;
      }

      const learner = await saveLearner({
        ...data,
        lastName,
      });

      setStudents((prev) => [...prev, learner]);
      await onRefresh();
      setModal(null);
      await liraAlert.fire({
        icon: "success",
        title: "The learner has been added successfully",
        confirmButtonText: "OK"
      });
    } catch (requestError) {
      if (!requestError.cancelled) await showError(requestError.message);
    }
  };

  const editLearner = async (data) => {
    try {
      const learner = await saveLearner(data, modal.student.id);
      setStudents((prev) => prev.map((s) => (s.id === learner.id ? { ...learner, expanded: s.expanded } : s)));
      await onRefresh();
      setModal(null);
      await liraAlert.fire({
        icon: "success",
        title: "The learner has been updated successfully",
        confirmButtonText: "OK"
      });
    } catch (requestError) {
      if (!requestError.cancelled) await showError(requestError.message);
    }
  };

  const deleteLearner = async (student) => {
    const confirmation = await liraAlert.fire({
      icon: "warning",
      title: "Archive this learner?",
      text: `${student.displayName} will be removed from your class roster. Choose why they are being archived.`,
      input: "select",
      inputOptions: Object.fromEntries(ARCHIVE_REASONS.map((reason) => [reason, reason])),
      inputPlaceholder: "Select an archive reason",
      inputValidator: (value) => !value && "An archive reason is required.",
      showCancelButton: true,
      confirmButtonText: "Archive",
      cancelButtonText: "Cancel"
    });
    if (!confirmation.isConfirmed) return;

    try {
      const response = await fetch(`${API_URL}/api/learners/${student.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-Teacher-Id": currentTeacher?.id || "" },
        body: JSON.stringify({ archiveReason: confirmation.value }),
      });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not delete learner."));
      setStudents((prev) => prev.filter((s) => s.id !== student.id));
      await liraAlert.fire({
        icon: "success",
        title: "The learner has been successfully archived",
        confirmButtonText: "OK"
      });
    } catch (requestError) {
      await showError(requestError.message);
    }
  };

  const toggleArchivedStudents = async () => {
    try {
      if (!showArchived) {
        const response = await fetch(`${API_URL}/api/learners?archived=true`, { headers: { "X-Teacher-Id": currentTeacher?.id || "" } });
        if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not load archived learners."));
        setArchivedStudents((await response.json()).map(learnerToStudent));
      }
      setShowArchived((value) => !value);
    } catch (requestError) { await showError(requestError.message); }
  };
  const archivedLearnerAction = async (student, permanent) => {
    if (permanent && !(await liraAlert.fire({ icon: "warning", title: "Permanently delete learner?", text: "This cannot be undone.", showCancelButton: true, confirmButtonText: "Delete permanently" })).isConfirmed) return;
    try {
      let restorePayload;
      if (!permanent && student.sectionArchived) {
        const action = await liraAlert.fire({
          icon: "warning",
          title: "Original section is archived",
          text: `${student.displayName} was in ${student.section}. Restore that section, or assign the learner to an active section.`,
          showCancelButton: true,
          showDenyButton: true,
          confirmButtonText: "Restore section and learner",
          denyButtonText: "Assign another section",
          cancelButtonText: "Cancel"
        });
        if (action.isDismissed) return;
        if (action.isConfirmed) {
          restorePayload = { restoreSection: true };
        } else if (action.isDenied) {
          const options = Object.fromEntries(sections.map((section) => [section.id, section.name]));
          if (!Object.keys(options).length) {
            await showWarning("Create or restore a section before assigning this learner.", "No active sections");
            return;
          }
          const destination = await liraAlert.fire({
            title: "Assign learner to a section",
            input: "select",
            inputOptions: options,
            inputPlaceholder: "Choose a section",
            showCancelButton: true,
            confirmButtonText: "Restore learner",
            inputValidator: (value) => !value && "Choose a section."
          });
          if (!destination.isConfirmed) return;
          restorePayload = { sectionId: destination.value };
        }
      }
      const response = await fetch(`${API_URL}/api/learners/${student.id}/${permanent ? "permanent" : "restore"}`, {
        method: permanent ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json", "X-Teacher-Id": currentTeacher?.id || "" },
        body: permanent ? undefined : JSON.stringify(restorePayload || {})
      });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update archived learner."));
      setArchivedStudents((items) => items.filter((item) => item.id !== student.id));
      if (!permanent) await onRefresh();
    } catch (requestError) { await showError(requestError.message); }
  };
  const toggleArchivedSections = async () => {
    try {
      if (!showArchivedSections) {
        const response = await fetch(`${API_URL}/api/sections?archived=true`, { headers: { "X-Teacher-Id": currentTeacher?.id || "" } });
        if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not load archived sections."));
        setArchivedSections(await response.json());
      }
      setShowArchivedSections((value) => !value);
    } catch (requestError) { await showError(requestError.message); }
  };
  const archivedSectionAction = async (section, permanent) => {
    if (permanent && !(await liraAlert.fire({ icon: "warning", title: "Permanently delete section?", text: "This cannot be undone.", showCancelButton: true, confirmButtonText: "Delete permanently" })).isConfirmed) return;
    try {
      const response = await fetch(`${API_URL}/api/sections/${section._id}/${permanent ? "permanent" : "restore"}`, { method: permanent ? "DELETE" : "POST", headers: { "X-Teacher-Id": currentTeacher?.id || "" } });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update archived section."));
      setArchivedSections((items) => items.filter((item) => item._id !== section._id));
      if (!permanent) await onRefresh();
    } catch (requestError) { await showError(requestError.message); }
  };

  const deleteSection = async () => {
    if (!sectionName) return;
    if (students.length > 0) {
      await showWarning(
        `Section ${sectionName} still has ${students.length} learner${students.length === 1 ? "" : "s"}. Remove or move all learners before deleting it.`,
        "Section cannot be deleted"
      );
      return;
    }

    const confirmation = await liraAlert.fire({
      icon: "warning",
      title: `Delete Section ${sectionName}?`,
      text: "This empty section will be permanently removed.",
      showCancelButton: true,
      confirmButtonText: "Delete section",
      cancelButtonText: "Cancel"
    });
    if (!confirmation.isConfirmed) return;

    try {
      const section = sections.find((item) => item.name === sectionName);
      if (!section?.id) throw new Error("Could not identify the selected section.");
      const response = await fetch(`${API_URL}/api/sections/${section.id}`, {
        method: "DELETE",
        headers: { "X-Teacher-Id": currentTeacher?.id || "" },
      });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not delete the section."));
      onSectionDeleted(section.id);
      await liraAlert.fire({
        icon: "success",
        title: "Section deleted successfully",
        text: `Section ${sectionName} has been removed.`,
        confirmButtonText: "OK"
      });
    } catch (requestError) {
      await showError(requestError.message);
    }
  };

  const handleFile = (file) => {
    if (!file) return;
    // File-selection and drop events can arrive more than once in quick
    // succession. Only one CSV import may create learners at a time.
    if (importingRef.current) return;
    importingRef.current = true;
    const reader = new FileReader();
    reader.onerror = async () => {
      importingRef.current = false;
      await showError("The selected CSV file could not be read.");
    };
    reader.onload = async (e) => {
      try {
      const text = e.target.result;
      const lines = text.split(/\r?\n/).filter((line) => line.trim());
      if (lines.length === 0) {
        await showWarning("The uploaded CSV file is empty.", "Empty CSV file");
        return;
      }
      const headers = parseCsvLine(lines[0] || "").map(csvHeaderKey);
      const nameColumn = findCsvNameColumn(headers);
      const lastNameColumn = nameColumn.index;
      const lrnColumn = headers.findIndex((header) => ["lrn", "learnerreferencenumber", "studentlrn"].includes(header));
      const sectionColumn = headers.findIndex((header) =>
        ["section", "sectionname", "classsection", "studentsection", "learnersection"].includes(header)
      );
      const hasHeaders = lastNameColumn >= 0 && lrnColumn >= 0 && sectionColumn >= 0;
      if (!hasHeaders) {
        const missingHeaders = [];
        if (lastNameColumn < 0) missingHeaders.push("Last Name or Full Name");
        if (lrnColumn < 0) missingHeaders.push("LRN");
        if (sectionColumn < 0) missingHeaders.push("Section");
        await showWarning(
          `The CSV header is not recognizable. Missing required column${missingHeaders.length === 1 ? "" : "s"}: ${missingHeaders.join(", ")}. Columns may be in any order, and additional columns are allowed.`,
          "CSV cannot be imported"
        );
        return;
      }
      const columns = { lastName: lastNameColumn, lrn: lrnColumn, section: sectionColumn };
      const startIdx = 1;
      if (lines.length === startIdx) {
        await showWarning("The CSV contains column headers but no learner records.", "Empty CSV file");
        return;
      }
      const newRows = [];
      const invalidRows = [];

      for (let i = startIdx; i < lines.length; i++) {
        const row = parseCsvLine(lines[i]);
        const lastName = formatStudentName(extractCsvLastName(row[columns.lastName], nameColumn.fullName));
        const lrn = String(row[columns.lrn] || "").replace(/\D/g, "");
        const section = String(row[columns.section] || "").trim();
        if (!lastName) continue;
        if (!section || !/^\d{12}$/.test(lrn)) {
          invalidRows.push(i + 1);
          continue;
        }
        newRows.push({
          lastName,
          lrn,
          section,
        });
      }

      const existingSectionNames = new Set(sections.map((section) => section.name.trim().toLowerCase()));
      const newSectionsByName = new Map();
      newRows.forEach(({ section }) => {
        const normalizedSection = section.toLowerCase();
        if (!existingSectionNames.has(normalizedSection) && !newSectionsByName.has(normalizedSection)) {
          newSectionsByName.set(normalizedSection, section);
        }
      });

      const newSections = [...newSectionsByName.values()];
      if (newSections.length > 0) {
        const sectionList = newSections.map((section) => `Section ${section}`).join(", ");
        const confirmation = await liraAlert.fire({
          icon: "info",
          title: `New section${newSections.length === 1 ? "" : "s"} detected`,
          text: `${sectionList} ${newSections.length === 1 ? "is" : "are"} not in your current sections. Continue importing and add ${newSections.length === 1 ? "this section" : "these sections"}?`,
          showCancelButton: true,
          confirmButtonText: "Continue import",
          cancelButtonText: "Cancel"
        });
        if (!confirmation.isConfirmed) return;
      }

      const results = [];
      // Process sequentially so collision prompts never overlap.
      for (const row of newRows) {
        try { results.push({ status: "fulfilled", value: await saveLearner(row) }); }
        catch (reason) { results.push({ status: "rejected", reason }); }
      }
      const failed = results.filter((result) => result.status === "rejected");
      const isDuplicateFailure = (result) => /already listed|already assigned|duplicate key|E11000|Duplicate learner skipped/i.test(result.reason?.message || "");
      const storedDuplicates = failed.filter(isDuplicateFailure);
      const ownershipFailures = failed.filter((result) => /managed by/i.test(result.reason?.message || ""));
      const otherFailures = failed.filter((result) => !isDuplicateFailure(result) && !/managed by/i.test(result.reason?.message || ""));
      await onRefresh();
      const importedCount = results.length - failed.length;
      const duplicateCount = storedDuplicates.length;
      if (duplicateCount > 0 || invalidRows.length > 0 || ownershipFailures.length > 0 || otherFailures.length > 0) {
        const summary = [`<div><strong>${importedCount}</strong> learner(s) imported</div>`];
        if (duplicateCount > 0) summary.push(`<div><strong>${duplicateCount}</strong> duplicate row(s) skipped</div>`);
        if (invalidRows.length > 0) summary.push(`<div><strong>${invalidRows.length}</strong> invalid row(s) skipped</div>`);
        if (ownershipFailures.length > 0) {
          summary.push(`<div style="margin-top:8px"><strong>Managed by another teacher:</strong></div>`);
          ownershipFailures.forEach((result) => {
            const safeMessage = String(result.reason?.message || "")
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;")
              .replace(/"/g, "&quot;")
              .replace(/'/g, "&#039;");
            summary.push(`<div>• ${safeMessage}</div>`);
          });
        }
        if (otherFailures.length > 0) summary.push(`<div><strong>${otherFailures.length}</strong> row(s) could not be imported</div>`);
        await liraAlert.fire({
          icon: ownershipFailures.length > 0 || otherFailures.length > 0 ? "warning" : "info",
          title: ownershipFailures.length > 0 ? "Section managed by another teacher" : "CSV import complete",
          html: `<div style="display:grid;gap:8px;text-align:left;max-width:300px;margin:0 auto">${summary.join("")}</div>`,
          footer: ownershipFailures.length > 0
            ? "Only the assigned teacher can manage learners in that section."
            : otherFailures.length > 0 ? "Please review the CSV data and try again." : undefined
        });
      }
      } catch (importError) {
        await showError(importError.message || "Could not import the CSV file.");
      } finally {
        importingRef.current = false;
        // Allow selecting the same file again after this import has ended.
        if (fileRef.current) fileRef.current.value = "";
      }
    };
    reader.readAsText(file);
  };

  const generateAiRecommendations = async (learners = students) => {
    const response = await fetch(`${API_URL}/api/learners/recommendations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Teacher-Id": currentTeacher?.id || "",
      },
      body: JSON.stringify({
        learners: learners.map((student) => ({
          id: student.id,
          comprehension: student.accuracy,
          readingAccuracy: student.readingAccuracy,
          wpm: student.wpm,
          riskLevel: riskLabel[riskOf(student)],
        })),
      }),
    });
    if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not generate AI recommendations."));
    const result = await response.json();
    return new Map(result.recommendations.map(({ id, recommendation }) => [String(id), recommendation]));
  };

  const verifyReportPassword = async (student) => {
    const confirmation = await liraAlert.fire({
      icon: "info",
      title: "Confirm report download",
      text: `Enter your password to download ${student ? `${student.displayName}'s` : `the report for Section ${sectionName}`} report.`,
      input: "password",
      inputPlaceholder: "Your password",
      inputAttributes: { autocapitalize: "off", autocorrect: "off", autocomplete: "one-time-code", name: "report-verification-password", "aria-label": "Password" },
      showCancelButton: true,
      confirmButtonText: "Download report",
      cancelButtonText: "Cancel",
      preConfirm: async (password) => {
        if (!password) {
          liraAlert.showValidationMessage("Enter your password to continue.");
          return false;
        }
        try {
          const response = await fetch(`${API_URL}/api/teachers/verify-password`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Teacher-Id": currentTeacher?.id || "" },
            body: JSON.stringify({ password }),
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.message || "Could not verify your password.");
          return true;
        } catch (requestError) {
          liraAlert.showValidationMessage(requestError.message);
          return false;
        }
      },
    });
    return confirmation.isConfirmed;
  };

  const printMarkup = (title, markup) => {
    const printFrame = document.createElement("iframe");
    printFrame.setAttribute("aria-hidden", "true");
    printFrame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0;";
    printFrame.srcdoc = `<!doctype html><html><head><title>${title}</title><style>
      @page { size: portrait; margin: 14mm; } * { box-sizing: border-box; }
      body { margin: 0; color: #222; background: #fff; font-family: Poppins, Segoe UI, sans-serif; font-size: 12px; }
      .student-print-report { display: block; width: 100%; } .student-report-letterhead { margin-bottom: 20px; text-align: center; }
      .student-report-school { font-size: 18px; font-weight: 700; } .student-report-system { max-width: 680px; margin: 5px auto 12px; font-size: 10px; line-height: 1.4; }
      .student-report-letterhead h1 { margin: 0 0 10px; font-size: 22px; } .student-report-details { display:flex; justify-content:center; gap:24px; flex-wrap:wrap; font-size:12px; }
      h2 { font-size: 15px; margin: 22px 0 9px; } .metrics { display:grid; grid-template-columns:repeat(2, 1fr); gap:8px; } .metric { border:1px solid #bbb; border-radius:7px; padding:9px; } .metric span { display:block; color:#666; font-size:10px; } .metric strong { font-size:17px; }
      .recommendation { border-left: 4px solid #e2938c; padding: 10px 12px; background:#fff7f4; line-height:1.5; }
      table { width:100%; border-collapse:collapse; font-size:10px; } th, td { padding:7px; border:1px solid #999; text-align:left; vertical-align:top; } th { background:#eee; font-weight:700; print-color-adjust:exact; }
      .heatmap-story { break-inside:avoid; margin: 12px 0; } .heatmap-story h3 { font-size:12px; margin:0 0 6px; } .heatmap-token { display:inline-block; margin:2px; padding:3px 5px; border:1.5px solid; border-radius:4px; } .heatmap-clear { color:#1f5d2d; border-color:#4e9c5d; background:#d9efd9; } .heatmap-retry { color:#9b2d22; border-color:#c54034; background:#f5c3bd; font-weight:700; } .heatmap-none { border-color:#888; background:#eee; }
      .legend { display:flex; gap:12px; font-size:10px; margin-bottom:8px; } .legend i { display:inline-block; width:11px; height:11px; border-radius:2px; vertical-align:-1px; margin-right:3px; }
    </style></head><body>${markup}</body></html>`;
    printFrame.onload = () => {
      const printWindow = printFrame.contentWindow;
      if (!printWindow) return;
      const removeFrame = () => printFrame.remove();
      printWindow.addEventListener("afterprint", removeFrame, { once: true });
      requestAnimationFrame(() => printWindow.print());
      window.setTimeout(removeFrame, 60000);
    };
    document.body.appendChild(printFrame);
  };

  const downloadStudentReport = async (student) => {
    if (!(await verifyReportPassword(student))) return;
    let recommendation;
    try {
      recommendation = (await generateAiRecommendations([student])).get(String(student.id)) || recommendationFor(student);
    } catch (requestError) {
      await showError(requestError.message, "AI recommendations unavailable");
      return;
    }

    const escape = (value) => String(value ?? "--").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
    // A learner's profile uses selected attempts, but the individual heatmap
    // should preserve every recorded word-reading observation in their history.
    const wordStatsByStory = student.storyResults.map((result) => ({
      title: `${result.storyTitle || "Untitled story"} — ${new Date(result.completedAt).toLocaleDateString()}`,
      stats: result.readingWordStats || [],
    }));
    const wordsAssessed = wordStatsByStory.reduce((total, item) => total + item.stats.length, 0);
    const wordsNeedingRetry = wordStatsByStory.reduce((total, item) => total + item.stats.filter((stat) => stat.retries > 0).length, 0);
    const attempts = sortStoryAttempts(student.storyResults, "completedAt", "desc");
    const teacherName = [currentTeacher?.firstName, currentTeacher?.lastName].filter(Boolean).join(" ") || "Unassigned";
    const risk = riskOf(student);
    const heatmapMarkup = wordStatsByStory.length
      ? wordStatsByStory.map(({ title: storyTitle, stats }) => `<div class="heatmap-story"><h3>${escape(storyTitle)}</h3>${stats.length ? stats.map((stat) => `<span class="heatmap-token ${stat.retries > 0 ? "heatmap-retry" : "heatmap-clear"}" title="${stat.retries > 0 ? "Word needs pronunciation support" : "Read without recorded difficulty"}">${escape(stat.word)}</span>`).join("") : "<span class=\"heatmap-token heatmap-none\">No word-level data</span>"}</div>`).join("")
      : "<p>No past reading attempt has word-level data yet.</p>";
    const attemptRows = attempts.length ? attempts.map((attempt) => `<tr><td>${escape(attempt.storyTitle)}</td><td>${attempt.readingWpm ?? "--"}</td><td>${attempt.readingAccuracy == null ? "--" : `${attempt.readingAccuracy}%`}</td><td>${attempt.total ? `${attempt.score}/${attempt.total} (${attempt.percentage}%)` : "No quiz"}</td><td>${escape(new Date(attempt.completedAt).toLocaleDateString())}</td><td>${attempt.selectedForAverage ? "Selected" : "Not selected"}</td></tr>`).join("") : "<tr><td colspan=\"6\">No assessment attempts recorded.</td></tr>";
    const markup = `<section class="student-print-report"><header class="student-report-letterhead"><div class="student-report-school">Navotas Elementary School - Central</div><div class="student-report-system">LIRA (Literacy Intelligence and Reading Assessment): A Multimodal Artificial Intelligence Framework for Early Literacy Risk Screening and Reading Comprehension Assessment Among Grade 3 Learners</div><h1>Individual Learner Reading Report</h1><div class="student-report-details"><span><strong>Learner:</strong> ${escape(student.displayName)}</span><span><strong>LRN:</strong> ${escape(student.lrn)}</span><span><strong>Section:</strong> ${escape(student.section)}</span><span><strong>Teacher:</strong> ${escape(teacherName)}</span></div></header><h2>Current Reading Profile</h2><div class="metrics"><div class="metric"><span>Reading Accuracy (word pronunciation)</span><strong>${student.readingAccuracy == null ? "--" : `${student.readingAccuracy}%`}</strong></div><div class="metric"><span>Reading Fluency</span><strong>${student.wpm == null ? "--" : `${student.wpm} WPM`}</strong></div><div class="metric"><span>Comprehension</span><strong>${student.accuracy == null ? "--" : `${student.accuracy}%`}</strong></div><div class="metric"><span>Risk Level</span><strong>${escape(riskLabel[risk])}</strong></div><div class="metric"><span>Words Assessed</span><strong>${wordsAssessed || "--"}</strong></div><div class="metric"><span>Words Needing Support</span><strong>${wordsAssessed ? `${wordsNeedingRetry} (${Math.round(wordsNeedingRetry / wordsAssessed * 100)}%)` : "--"}</strong></div></div><h2>AI Recommendation</h2><div class="recommendation">${escape(recommendation)}</div><h2>Individual Word Heatmap</h2><div class="legend"><span><i style="background:#d9efd9"></i>Read without recorded difficulty</span><span><i style="background:#f5c3bd"></i>Needs pronunciation support</span></div><p>Word-level results from every stored reading attempt, grouped by story and date. Words needing support are bold and outlined so they remain visible in printed PDFs.</p>${heatmapMarkup}<h2>Assessment History</h2><table><thead><tr><th>Story</th><th>WPM</th><th>Reading Accuracy</th><th>Comprehension</th><th>Completed</th><th>Average</th></tr></thead><tbody>${attemptRows}</tbody></table></section>`;
    printMarkup(`${student.displayName} Reading Report`, markup);
  };

  const printReport = async () => {
    if (!sectionName) {
      await showWarning("Select a section before downloading its report.", "Section required");
      return;
    }

    if (!(await verifyReportPassword()) || !reportRef.current) return;

    let aiRecommendations;
    try {
      aiRecommendations = await generateAiRecommendations();
    } catch (requestError) {
      await showError(requestError.message, "AI recommendations unavailable");
      return;
    }

    // Print from an isolated document. Other pages load global @media print
    // rules that hide their own content, which can otherwise hide this report.
    const printFrame = document.createElement("iframe");
    printFrame.setAttribute("aria-hidden", "true");
    printFrame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0;";
    const reportClone = reportRef.current.cloneNode(true);
    reportClone.querySelectorAll("[data-recommendation-id]").forEach((cell) => {
      const recommendation = aiRecommendations.get(cell.dataset.recommendationId);
      if (recommendation) cell.textContent = recommendation;
    });
    const reportMarkup = reportClone.outerHTML;
    printFrame.srcdoc = `<!doctype html>
      <html><head><title>Section Report</title><style>
        @page { size: landscape; margin: 14mm; }
        * { box-sizing: border-box; }
        body { margin: 0; color: #222; background: #fff; font-family: Poppins, Segoe UI, sans-serif; }
        .student-print-report { display: block; width: 100%; }
        .student-report-letterhead { margin-bottom: 20px; text-align: center; }
        .student-report-school { font-size: 18px; font-weight: 700; }
        .student-report-system { max-width: 900px; margin: 5px auto 12px; font-size: 10px; line-height: 1.4; }
        .student-report-letterhead h1 { margin: 0 0 10px; font-size: 22px; }
        .student-report-details { display: flex; justify-content: center; gap: 40px; font-size: 13px; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; }
        th, td { padding: 8px; border: 1px solid #999; text-align: left; vertical-align: top; }
        th { background: #eee; font-weight: 700; print-color-adjust: exact; }
      </style></head><body>${reportMarkup}</body></html>`;
    printFrame.onload = () => {
      const printWindow = printFrame.contentWindow;
      if (!printWindow) return;
      const removeFrame = () => printFrame.remove();
      printWindow.addEventListener("afterprint", removeFrame, { once: true });
      requestAnimationFrame(() => printWindow.print());
      window.setTimeout(removeFrame, 60000);
    };
    document.body.appendChild(printFrame);
  };

  return (
    <div>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div><h1 className="text-3xl font-bold" style={{ color: C.text }}>Manage Students</h1><p className="text-sm mt-1" style={{ color: C.textMuted }}>Your class roster and quick-view reading stats</p></div>
        <div className="flex items-center gap-5 pt-1"><ArchiveSwitch checked={showArchived} onChange={toggleArchivedStudents} label="Archived learners" /><ArchiveSwitch checked={showArchivedSections} onChange={toggleArchivedSections} label="Archived sections" /></div>
      </div>
      {error && <div className="text-sm mt-3" style={{ color: "#C0504D" }}>{error} <button onClick={onRefresh} className="underline">Try again</button></div>}

      <div
        className="mt-6 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center py-8 cursor-pointer"
        style={{ background: C.dropzoneBg, borderColor: C.dropzoneBorder }}
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); handleFile(e.dataTransfer.files?.[0]); }}
      >
      <Upload size={20} color="#4A4A4A" />

<div
  className="font-medium mt-2 text-center"
  style={{ color: C.text }}
>
  Drag & Drop your CSV roster here, or click to upload
</div>

<div
  className="text-xs mt-2 text-center w-full"
  style={{ color: C.textMuted }}
>
  <div className="mx-auto max-w-5xl">
    Columns expected: LRN, Last Name (or Full Name / Name), and Section.
  </div>

  <div className="mx-auto max-w-5xl mt-1">
    Full names: “Lastname, Firstname Middlename” (quote the CSV field) or “Firstname Middlename Lastname”.  For ambiguous compound surnames, use a Last Name column or the comma format.
  </div>
</div>

<input
  ref={fileRef}
  type="file"
  accept=".csv"
  className="hidden"
  onChange={(e) => handleFile(e.target.files?.[0])}
/>

</div>

      <div className="flex items-center gap-3 mt-4 flex-wrap">
        {sections.length > 0 && <SectionSelect sections={sections.map((section) => section.name)} selectedSection={sectionName} onChange={onSectionChange} className="rounded-full px-4 py-2" />}
        {sectionName && (
          <button
            onClick={deleteSection}
            className="px-4 py-2 rounded-full font-semibold flex items-center gap-2"
            style={{ background: "#fff", border: "1px solid #C0504D", color: "#A33E3B" }}
            title={students.length > 0 ? "Only empty sections can be deleted" : `Delete Section ${sectionName}`}
          >
            <Trash2 size={16} /> Delete section
          </button>
        )}
        <div className="flex items-center gap-2 flex-1 min-w-[200px] rounded-full px-4 py-2" style={{ background: C.cardBg, border: `1px solid ${C.cardBorder}` }}>
          <Search size={16} color={C.textMuted} />
          <input
            name="learner-search"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search learners..."
            className="outline-none flex-1 text-sm bg-transparent"
          />
        </div>
        <button onClick={printReport} className="px-5 py-2 rounded-full font-semibold text-white" style={{ background: C.coral }}>
          Download Report
        </button>

        <button
          disabled={!sectionName}
          onClick={() => setModal({ type: "add" })}
          className="px-5 py-2 rounded-full font-semibold disabled:cursor-not-allowed"
          style={{ background: sectionName ? "#fff" : "#E5E7EB", border: sectionName ? `1px solid ${C.cardBorder}` : "1px solid #9CA3AF", color: sectionName ? C.text : "#6B7280" }}
          title={!sectionName ? "A section is required before adding a learner." : "Add learner"}
        >
          + Add learner
        </button>
      </div>

      {showArchivedSections && <div className="mt-4 grid gap-2"><div className="text-xs font-bold uppercase tracking-wide px-1" style={{ color: C.textMuted }}>Archived sections</div>{archivedSections.length ? archivedSections.map((section) => <div key={section._id} className="rounded-xl p-3 flex justify-between" style={{ background: C.cardBg, border: `1px solid ${C.cardBorder}` }}><span className="font-bold">{section.name}</span><span className="flex gap-3"><button title="Restore" aria-label="Restore section" className="text-green-700" onClick={() => archivedSectionAction(section, false)}><Undo2 size={17} /></button><button title="Delete permanently" aria-label="Permanently delete section" className="text-red-700" onClick={() => archivedSectionAction(section, true)}><Trash2 size={17} /></button></span></div>) : <span className="text-sm" style={{ color: C.textMuted }}>No archived sections.</span>}</div>}

      {showArchived && <div className="mt-5 grid gap-3"><div className="text-xs font-bold uppercase tracking-wide px-1" style={{ color: C.textMuted }}>Archived learners</div>{archivedStudents.length ? archivedStudents.filter((student) => student.displayName.toLowerCase().includes(search.toLowerCase())).map((student) => <div key={student.id} className="flex items-center justify-between rounded-xl p-4" style={{ background: C.cardBg, border: `1px solid ${C.cardBorder}` }}><span className="grid gap-1"><span><strong>{student.displayName}</strong> <span className="text-sm" style={{ color: C.textMuted }}>({student.section})</span></span><span className="text-sm" style={{ color: C.textMuted }}>Archive reason: {student.archiveReason || "Not recorded"}</span></span><div className="flex gap-3"><button title="Restore" aria-label="Restore learner" className="text-green-700" onClick={() => archivedLearnerAction(student, false)}><Undo2 size={18} /></button><button title="Delete permanently" aria-label="Permanently delete learner" className="text-red-700" onClick={() => archivedLearnerAction(student, true)}><Trash2 size={18} /></button></div></div>) : <div className="text-center py-10 text-sm" style={{ color: C.textMuted }}>No archived learners.</div>}</div>}
      {!showArchived && !showArchivedSections && <>
      <div className="grid px-5 py-2 mt-5 text-xs font-semibold border border-transparent" style={{ gridTemplateColumns: STUDENT_COLUMNS, color: C.textMuted }}>
        <div>Learner</div><div>WPM</div><div className="text-center">Comprehension Score</div><div className="text-center">Reading Accuracy</div><div>Latest Test</div><div>Risk Level</div><div className="text-right">Actions</div>
      </div>

      {loading && <div className="text-center py-10 text-sm" style={{ color: C.textMuted }}>Loading learners...</div>}
      {!loading && filtered.map((s) => (
        <StudentRow
          key={s.id}
          s={s}
          onEdit={(st) => setModal({ type: "edit", student: st })}
          onDelete={deleteLearner}
          onToggle={toggle}
          onSelectScore={selectScoreForAverage}
          onDownloadReport={downloadStudentReport}
          onRecordingDeleted={(learnerId, resultId) => setStudents((previous) => previous.map((student) => student.id === learnerId
            ? { ...student, storyResults: student.storyResults.map((result) => result.id === resultId ? { ...result, recordingSegmentCount: 0 } : result) }
            : student))}
        />
      ))}
      {!loading && filtered.length === 0 && (
        <div className="text-center py-10 text-sm" style={{ color: C.textMuted }}>No learners match your search.</div>
      )}
      </>}

      <section ref={reportRef} className="student-print-report">
        <header className="student-report-letterhead">
          <div className="student-report-school">Navotas Elementary School - Central</div>
          <div className="student-report-system">
            LIRA (Literacy Intelligence and Reading Assessment): A Multimodal Artificial Intelligence Framework for Early Literacy Risk Screening and Reading Comprehension Assessment Among Grade 3 Learners
          </div>
          <h1>Learner Reading Progress Report</h1>
          <div className="student-report-details">
            <span><strong>Section:</strong> {sectionName || "Unassigned"}</span>
            <span><strong>Teacher:</strong> {[currentTeacher?.firstName, currentTeacher?.lastName].filter(Boolean).join(" ") || "Unassigned"}</span>
          </div>
        </header>
        <table>
          <thead>
            <tr>
              <th>No.</th>
              <th>Learner</th>
              <th>LRN</th>
              <th>WPM</th>
              <th>Comprehension Score</th>
              <th>Reading Accuracy</th>
              <th>History</th>
              <th>Risk Level</th>
              <th>AI Recommendation</th>
            </tr>
          </thead>
          <tbody>
            {students.map((student, index) => {
              const risk = riskOf(student);
              const action = recommendationFor(student);
              return (
                <tr key={`print-${student.id}`}>
                  <td>{index + 1}</td>
                  <td>{student.lastName}</td>
                  <td>{student.lrn || "--"}</td>
                  <td>{student.wpm == null ? "--" : student.wpm}</td>
                  <td>{student.accuracy == null ? "--" : `${student.accuracy}%`}</td>
                  <td>{student.readingAccuracy == null ? "--" : `${student.readingAccuracy}%`}</td>
                  <td>{student.historyDate}</td>
                  <td>{riskLabel[risk]}</td>
                  <td data-recommendation-id={student.id}>{action}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {modal?.type === "add" && (
        <LearnerFormModal mode="add" sectionName={sectionName} onCancel={() => setModal(null)} onSubmit={addLearner} />
      )}
      {modal?.type === "edit" && (
        <LearnerFormModal mode="edit" initial={modal.student} sectionName={sectionName} onCancel={() => setModal(null)} onSubmit={editLearner} />
      )}
    </div>
  );
}

// ---------- Add Flashcard modal ----------
function AddFlashcardModal({ initialLang = "ENG", onCancel, onSubmit }) {
  const [text, setText] = useState("");
  const [category, setCategory] = useState("easy");
  const [lang, setLang] = useState(initialLang);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const clear = () => { setText(""); setCategory("easy"); setLang(initialLang); };
  
  const words = countWords(text);
  const isOverLimit = words > 250;
  const valid = text.trim().length > 0 && !isOverLimit;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center z-50"
      style={{ background: "rgba(60,50,45,0.35)" }}
    >
      <div
        className="rounded-3xl p-7 w-[420px]"
        style={{ background: C.cream }}
      >
        <div className="flex items-center justify-between mb-4">
          <div
            className="flex items-center gap-2 text-xl font-bold"
            style={{ color: C.text }}
          >
            <img
              src="/UI_Designs/ANIMALS/I_Pig.png"
              alt="Pig"
              className="w-8 h-8 object-contain"
            />
            Add an item
          </div>

          <button
            onClick={clear}
            className="text-xs px-3 py-1 rounded-full"
            style={{ background: C.low, color: C.lowText }}
          >
            clear
          </button>
        </div>

        <Field label="Type your item" required>
          <textarea
            value={text}
            rows={3}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg px-3 py-2 text-sm outline-none resize-none"
            style={{ background: "#FBE3C0" }}
            placeholder="Type word, phrase, or sentence..."
          />
          <div className="flex justify-between items-center mt-1 text-xs">
            <span style={{ color: isOverLimit ? "#C0504D" : C.textMuted }}>
              {isOverLimit && "Exceeded limit! "}Max 250 words
            </span>
            <span style={{ color: isOverLimit ? "#C0504D" : C.textMuted, fontWeight: isOverLimit ? 700 : 500 }}>
              {words}/250 words
            </span>
          </div>
        </Field>

        <Field label="Category" required>
          <div className="flex gap-3">
            {Object.entries(CAT_META).map(([key, meta]) => (
              <button
                type="button"
                key={key}
                onClick={() => setCategory(key)}
                className="flex-1 rounded-lg py-2 font-semibold text-sm text-white relative"
                style={{
                  background: meta.border,
                  border: category === key ? "3px solid #A96822" : "3px solid transparent",
                  boxShadow: category === key ? "0 0 0 3px rgba(237, 167, 81, 0.28)" : "none",
                  opacity: category === key ? 1 : 0.48,
                  transform: category === key ? "translateY(-1px)" : "none",
                }}
                aria-pressed={category === key}
              >
                {category === key ? `✓ ${meta.label}` : meta.label}
              </button>
            ))}
          </div>
        </Field>

        <Field label="Language" required>
          <div className="flex gap-3">
            {["ENG", "FIL"].map((value) => (
              <button
                type="button"
                key={value}
                onClick={() => setLang(value)}
                className="flex-1 rounded-lg py-2 font-semibold text-sm"
                style={{
                  background: lang === value ? "#FBE3C0" : "#F4EFE7",
                  color: lang === value ? "#704719" : C.textMuted,
                  border: lang === value ? "3px solid #D58B35" : "3px solid transparent",
                  boxShadow: lang === value ? "0 0 0 3px rgba(237, 167, 81, 0.28)" : "none",
                  opacity: lang === value ? 1 : 0.58,
                  transform: lang === value ? "translateY(-1px)" : "none",
                }}
                aria-pressed={lang === value}
              >
                {lang === value ? `✓ ${value}` : value}
              </button>
            ))}
          </div>
        </Field>

        <div className="flex gap-3 mt-5">
          <button disabled={submitting} onClick={onCancel} className="flex-1 rounded-full py-2 font-medium" style={{ border: `1px solid ${C.cardBorder}`, color: C.text, opacity: submitting ? 0.55 : 1 }}>
            Cancel
          </button>
          <button
            disabled={!valid || submitting}
            onClick={async () => {
              if (!valid || submitLock.current) return;
              submitLock.current = true;
              setSubmitting(true);
              try {
                await onSubmit({ content: text.trim(), category, lang });
              } finally {
                submitLock.current = false;
                setSubmitting(false);
              }
            }}
            className="flex-1 rounded-full py-2 font-semibold text-white"
            style={{ background: valid && !submitting ? "#EDA751" : "#EAD9BE", cursor: valid && !submitting ? "pointer" : "not-allowed" }}
          >
            {submitting ? "Adding..." : "Add item"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Flashcard item chip + expanded detail card ----------
function FlashcardChip({ item, onDragStart, onDropItem, onClick }) {
  const meta = CAT_META[item.category];
  const canManage = !item.isLibrary;

  return (
    <div
      draggable={canManage}
      onDragStart={(e) => {
        if (!canManage) {
          e.preventDefault();
          return;
        }
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(item.id));
        onDragStart(e, item.id);
      }}
      onDragEnd={(e) => {
        e.currentTarget.classList.remove("dragging");
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDropItem(e, item.id, item.category);
      }}
      onClick={() => canManage && onClick(item.id)}
      className={`flashcard-chip ${item.category}${item.isLibrary ? " library" : ""}`}
      style={{
        background: item.isLibrary ? "#F1EEE7" : meta.pill,
        color: item.isLibrary ? "#777169" : meta.text,
        cursor: canManage ? "grab" : "default",
      }}
      title={canManage
        ? `${item.content}\n\nClick to edit • Drag to move`
        : `${item.content}\n\nLIRA Library flashcard • Read only`}
    >
      {item.isLibrary && (
        <span className="flashcard-library-badge">
          <Lock size={10} aria-hidden="true" /> LIRA Library
        </span>
      )}
      <span className="flashcard-chip-content">{item.content}</span>
    </div>
  );
}

function FlashcardDetail({ item, onClose, onSave, onDeleteRequest }) {
  const [content, setContent] = useState(item.content);
  const meta = CAT_META[item.category];

  const words = countWords(content);
  const isOverLimit = words > 250;

  return (
    <div
      className="flashcard-detail"
      style={{ background: meta.pill }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="flashcard-detail-card"
        style={{ background: "#fff", border: `1px solid ${C.cardBorder}` }}
      >
        <div className="flex items-center justify-between mb-3">
          <div className="font-bold" style={{ color: C.text }}>Edit flashcard</div>
          <button
            onClick={() => setContent("")}
            className="text-xs px-3 py-1 rounded-full"
            style={{ background: C.low, color: C.lowText }}
          >
            clear
          </button>
        </div>

        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={3}
          className="w-full rounded-lg px-3 py-2 text-sm outline-none resize-none"
          style={{ background: "#EFEFEF", color: C.text }}
        />

        <div className="flex justify-between items-center mt-1 text-xs">
          <span style={{ color: isOverLimit ? "#C0504D" : C.textMuted }}>
            {isOverLimit && "Exceeded limit! "}Max 250 words
          </span>
          <span style={{ color: isOverLimit ? "#C0504D" : C.textMuted, fontWeight: isOverLimit ? 700 : 500 }}>
            {words}/250 words
          </span>
        </div>

        <div className="flex items-center justify-end gap-2 mt-4 flex-wrap">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-full text-sm font-semibold"
            style={{ background: "#F4EFE7", border: `1px solid ${C.cardBorder}`, color: C.text }}
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={() => onDeleteRequest(item)}
            className="px-4 py-2 rounded-full text-sm font-semibold"
            style={{ background: "#FCE8E6", border: "1px solid #D98279", color: "#A9433A" }}
          >
            Remove
          </button>

          <button
            type="button"
            disabled={isOverLimit || !content.trim()}
            onClick={() => {
              if (isOverLimit || !content.trim()) return;
              onSave(item.id, content.trim(), item.category);
              onClose();
            }}
            title={isOverLimit ? "Cannot save: exceeds 250 words" : "Save changes"}
            className="px-5 py-2 rounded-full text-sm font-semibold text-white"
            style={{
              background: isOverLimit || !content.trim() ? "#C8C8C8" : "#4FA96A",
              cursor: isOverLimit || !content.trim() ? "not-allowed" : "pointer",
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

function FlashcardColumn({
  cat,
  items,
  onDropColumn,
  onDropItem,
  onDragStart,
  onOpen,
  openId,
  onSave,
  onClose,
  onDeleteRequest,
  archivedActions,
}) {
  const meta = CAT_META[cat];
  const opened = items.find((i) => i.id === openId);

  return (
    <div className="mb-5">
      <div
        className="flex items-center gap-2 text-sm font-semibold mb-2"
        style={{ color: C.text }}
      >
        <Heart size={14} fill={meta.heart} color={meta.heart} />
        {meta.label}
      </div>

      <div
        className={`flashcard-column ${cat}`}
        style={{ background: "#fff", border: `1.5px solid ${meta.border}` }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          e.currentTarget.classList.add("drag-over");
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            e.currentTarget.classList.remove("drag-over");
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.currentTarget.classList.remove("drag-over");
          if (e.target.closest(".flashcard-chip")) return;
          onDropColumn(e, cat);
        }}
      >
        {items.length > 5 && (
          <div
            className="flashcard-overflow-dot"
            title="More than 5 items"
          />
        )}

        {items.length === 0 && (
          <div className="flashcard-empty">
            {archivedActions ? "No archived flashcards" : "Drop flashcards here"}
          </div>
        )}

        {items.map((item) => archivedActions ? (
          <div key={item.id} className={`flashcard-chip ${item.category} flex items-center gap-3`} style={{ background: meta.pill, color: meta.text, cursor: "default" }}>
            <span className="flashcard-chip-content">{item.content}</span>
            <div className="flex gap-2 shrink-0"><button title="Restore" aria-label="Restore flashcard" className="text-green-700" onClick={() => archivedActions.restore(item)}><Undo2 size={16} /></button><button title="Delete permanently" aria-label="Permanently delete flashcard" className="text-red-700" onClick={() => archivedActions.permanent(item)}><Trash2 size={16} /></button></div>
          </div>
        ) : (
          <FlashcardChip
            key={item.id}
            item={item}
            onDragStart={onDragStart}
            onDropItem={onDropItem}
            onClick={onOpen}
          />
        ))}

        {opened && (
          <FlashcardDetail
            item={opened}
            onClose={onClose}
            onSave={onSave}
            onDeleteRequest={onDeleteRequest}
          />
        )}
      </div>
    </div>
  );
}

function Flashcards({ currentTeacher }) {
  const [items, setItems] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lang, setLang] = useState("ENG");
  const [showArchived, setShowArchived] = useState(false);
  const flashcardUrl = (id = "") => `${API_URL}/api/flashcards${id ? `/${id}` : ""}`;
  const teacherHeaders = (json = false) => ({
    "X-Teacher-Id": currentTeacher?.id || "",
    ...(json ? { "Content-Type": "application/json" } : {}),
  });

  const loadFlashcards = async (archived = false) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${flashcardUrl()}${archived ? "?archived=true" : ""}`, { headers: teacherHeaders() });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not load flashcards."));
      const result = await response.json();
      setItems(result.map((item) => ({ ...item, id: item._id })));
    } catch (loadError) {
      setError(loadError.message || "Could not load flashcards.");
    } finally {
      setLoading(false);
    }
  };

  const toggleArchived = () => {
    const next = !showArchived;
    setShowArchived(next);
    setOpenId(null);
    loadFlashcards(next);
  };
  const archivedFlashcardAction = async (item, permanent) => {
    if (permanent && !(await liraAlert.fire({ icon: "warning", title: "Permanently delete flashcard?", text: "This cannot be undone.", showCancelButton: true, confirmButtonText: "Delete permanently" })).isConfirmed) return;
    try {
      const response = await fetch(`${flashcardUrl(item.id)}/${permanent ? "permanent" : "restore"}`, { method: permanent ? "DELETE" : "POST", headers: teacherHeaders() });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update archived flashcard."));
      setItems((items) => items.filter((entry) => entry.id !== item.id));
    } catch (requestError) { await showError(requestError.message); }
  };

  useEffect(() => {
    if (!currentTeacher?.id) return undefined;
    const timer = window.setTimeout(loadFlashcards, 0);
    return () => window.clearTimeout(timer);
  }, [currentTeacher?.id]);

  const updateFlashcard = async (id, updates) => {
    const response = await fetch(flashcardUrl(id), {
      method: "PUT",
      headers: teacherHeaders(true),
      body: JSON.stringify(updates),
    });
    if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update flashcard."));
    return response.json();
  };

  const onDragStart = (e, id) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(id));
    e.currentTarget.classList.add("dragging");
  };

  const onDropColumn = (e, cat) => {
    e.preventDefault();

    const id = e.dataTransfer.getData("text/plain");
    if (!id) return;

    const draggedItem = items.find((item) => item.id === id);
    if (!draggedItem) return;

    const remaining = items.filter((item) => item.id !== id);
    const movedItem = { ...draggedItem, category: cat };
    let lastIndex = -1;
    remaining.forEach((item, index) => {
      if (item.category === cat) lastIndex = index;
    });
    const nextItems = [...remaining];
    nextItems.splice(lastIndex + 1, 0, movedItem);
    setItems(nextItems);

    Promise.all(nextItems.filter((item) => item.category === cat && !item.isLibrary).map((item, order) => updateFlashcard(item.id, { category: cat, order }))).catch(async (saveError) => {
      await showError(saveError.message);
      loadFlashcards();
    });
  };

  const onDropItem = (e, targetId, targetCategory) => {
    e.preventDefault();
    e.stopPropagation();

    const draggedId = e.dataTransfer.getData("text/plain");

    if (!draggedId || draggedId === targetId) return;

    const draggedItem = items.find((item) => item.id === draggedId);
    if (!draggedItem) return;

    const remaining = items.filter((item) => item.id !== draggedId);
    const movedItem = { ...draggedItem, category: targetCategory };
    const targetIndex = remaining.findIndex((item) => item.id === targetId);
    const nextItems = [...remaining];
    nextItems.splice(targetIndex === -1 ? nextItems.length : targetIndex, 0, movedItem);
    setItems(nextItems);

    Promise.all(nextItems.filter((item) => item.category === targetCategory && !item.isLibrary).map((item, order) => updateFlashcard(item.id, { category: targetCategory, order }))).catch(async (saveError) => {
      await showError(saveError.message);
      loadFlashcards();
    });
  };

  const onSaveContent = async (id, content, category) => {
    if (countWords(content) > 250) return;
    try {
      const saved = await updateFlashcard(id, { content, category });
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...saved, id: saved._id } : it)));
      await liraAlert.fire({
        icon: "success",
        title: "Flashcard updated successfully",
        confirmButtonText: "OK",
      });
    } catch (saveError) {
      await showError(saveError.message);
    }
  };

  const addItem = async (data) => {
    if (countWords(data.content) > 250) return;
    try {
      let flashcardLanguage = data.lang;
      const detectedLanguage = detectFlashcardLanguage(data.content);
      if (detectedLanguage && detectedLanguage !== data.lang) {
        const detectedLabel = detectedLanguage === "FIL" ? "Filipino" : "English";
        const selectedLabel = data.lang === "FIL" ? "Filipino" : "English";
        const choice = await liraAlert.fire({
          icon: "question",
          title: "Check flashcard language",
          text: `This flashcard appears to be ${detectedLabel}, but you selected ${selectedLabel}. Change its language to ${detectedLabel}?`,
          showDenyButton: true,
          showCancelButton: true,
          confirmButtonText: `Use ${detectedLabel}`,
          denyButtonText: `Keep ${selectedLabel}`,
          confirmButtonColor: "#3D995A",
          denyButtonColor: "#DC3545",
          customClass: {
            popup: "lira-sweet-alert",
            confirmButton: "lira-sweet-alert-button",
            denyButton: "lira-sweet-alert-button",
            cancelButton: "lira-sweet-alert-button",
          },
          cancelButtonText: "Back to editing",
          allowOutsideClick: false,
        });
        if (choice.isConfirmed) flashcardLanguage = detectedLanguage;
        else if (!choice.isDenied) return;
      }
      const response = await fetch(flashcardUrl(), {
        method: "POST",
        headers: teacherHeaders(true),
        body: JSON.stringify({ ...data, lang: flashcardLanguage }),
      });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not add flashcard."));
      const saved = await response.json();
      setItems((prev) => [...prev, { ...saved, id: saved._id }]);
      setLang(flashcardLanguage);
      setShowAdd(false);
      await liraAlert.fire({
        icon: "success",
        title: "Flashcard added successfully",
        confirmButtonText: "OK",
      });
    } catch (saveError) {
      await showError(saveError.message);
    }
  };

  const visibleItems = items.filter((item) => item.lang === lang);

  const confirmDelete = async () => {
    try {
      const response = await fetch(flashcardUrl(deleteTarget.id), { method: "DELETE", headers: teacherHeaders() });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not delete flashcard."));
      setItems((prev) => prev.filter((it) => it.id !== deleteTarget.id));
      setDeleteTarget(null);
      setOpenId(null);
      await liraAlert.fire({
        icon: "success",
        title: "Flashcard deleted successfully",
        confirmButtonText: "OK",
      });
    } catch (deleteError) {
      await showError(deleteError.message);
    }
  };

  return (
    <div>
      <div className="flex items-start justify-between">
        <div>
          <h1
            className="text-3xl font-bold"
            style={{ color: C.text }}
          >
            Manage Flashcards
          </h1>

          <p
            className="text-sm mt-1"
            style={{ color: C.textMuted }}
          >
            Drag words between columns to change difficulty.
            <br />
            You can also drag items within a category to reorder them.
            <br />
            Maximum of 5 items per category are recommended (up to 250 words per item).
          </p>
        </div>

        <div className="flex items-center gap-3">
          <ArchiveSwitch checked={showArchived} onChange={toggleArchived} />
          <div className="sm-lang-toggle" role="group" aria-label="Language filter">
            {["ENG", "FIL"].map((value) => (
              <button
                type="button"
                key={value}
                className={`sm-lang-option ${lang === value ? "is-active" : ""}`}
                onClick={() => { setLang(value); setOpenId(null); }}
              >
                {value}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={showArchived}
            onClick={() => setShowAdd(true)}
            className="px-5 py-2 rounded-full font-semibold whitespace-nowrap"
            style={{
              background: showArchived ? "#E5E7EB" : "#fff",
              border: `1px solid ${showArchived ? "#D1D5DB" : C.cardBorder}`,
              color: showArchived ? "#9CA3AF" : C.text,
              cursor: showArchived ? "not-allowed" : "pointer",
            }}
          >
            + Add flashcard
          </button>
        </div>
      </div>

      <div className="mt-6">
        {loading && <div className="text-center py-8 text-sm" style={{ color: C.textMuted }}>Loading flashcards...</div>}
        {error && <div className="text-center py-8 text-sm" style={{ color: "#C0504D" }}>{error}</div>}
        {!loading && !error && visibleItems.length === 0 && <div className="text-center py-8 text-sm" style={{ color: C.textMuted }}>No {showArchived ? "archived" : lang} flashcards yet.</div>}
        {["easy", "medium", "hard"].map((cat) => (
          <FlashcardColumn
            key={cat}
            cat={cat}
            items={visibleItems.filter((i) => i.category === cat)}
            onDropColumn={showArchived ? () => {} : onDropColumn}
            onDropItem={showArchived ? () => {} : onDropItem}
            onDragStart={showArchived ? () => {} : onDragStart}
            onOpen={showArchived ? () => {} : setOpenId}
            openId={openId}
            onSave={onSaveContent}
            onClose={() => setOpenId(null)}
            onDeleteRequest={setDeleteTarget}
            archivedActions={showArchived ? { restore: (item) => archivedFlashcardAction(item, false), permanent: (item) => archivedFlashcardAction(item, true) } : null}
          />
        ))}
      </div>

      {showAdd && (
        <AddFlashcardModal
          initialLang={lang}
          onCancel={() => setShowAdd(false)}
          onSubmit={addItem}
        />
      )}

      {deleteTarget && (
        <DeleteConfirmModal
          title="Remove this item?"
          subtitle={`“${deleteTarget.content.slice(0, 70)}${deleteTarget.content.length > 70 ? "…" : ""}” will be removed from your flashcards.`}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={confirmDelete}
        />
      )}
    </div>
  );
}

// ---------- Story cover card ----------
function StoryCover({ story, canManage, onEdit, onDeleteRequest, archivedActions }) {
  return (
    <div className="relative">
      <div
        className={`relative rounded-xl overflow-hidden flex flex-col justify-between p-3 ${canManage ? "cursor-pointer" : ""}`}
        style={{ background: story.coverImage ? "#000" : story.cover, aspectRatio: "3/3.6", border: "1px solid rgba(0,0,0,0.05)" }}
        onClick={() => canManage && onEdit(story)}
        role={canManage ? "button" : undefined}
        tabIndex={canManage ? 0 : undefined}
        onKeyDown={(e) => { if (canManage && e.key === "Enter") onEdit(story); }}
        aria-label={canManage ? `Open ${story.title}` : undefined}
      >
        {story.coverImage && (
          <img
            src={story.coverImage}
            alt={story.title}
            className="absolute inset-0 w-full h-full object-cover"
            draggable={false}
          />
        )}
        {story.coverImage && (
          <div
            className="absolute inset-x-0 bottom-0 h-16"
            style={{ background: "linear-gradient(to top, rgba(0,0,0,0.55), rgba(0,0,0,0))" }}
          />
        )}
        {!story.coverImage && (
          <div className="relative font-extrabold text-lg leading-tight" style={{ color: story.coverText }}>{story.title}</div>
        )}
        <div className="absolute bottom-3 left-3">
          <span
            className="px-2 py-1 rounded-full text-xs font-semibold"
            style={{
              background: "#FBE3C0",
              color: "#8A6B2A",
            }}
          >
            {story.questions.filter((q) => q.question).length} Qs
          </span>
        </div>
      </div>
      <div className="text-xs mt-2 truncate" style={{ color: C.textMuted }}>Uploaded by {story.uploadedBy || "Unknown teacher"}</div>
      {archivedActions ? <div className="flex gap-3 mt-2"><button title="Restore" aria-label="Restore story" className="text-green-700" onClick={() => archivedActions.restore(story)}><Undo2 size={16} /></button><button title="Delete permanently" aria-label="Permanently delete story" className="text-red-700" onClick={() => archivedActions.permanent(story)}><Trash2 size={16} /></button></div> : canManage && <button
        onClick={(e) => { e.stopPropagation(); onDeleteRequest(story); }}
        className="absolute -top-2 -right-2 w-7 h-7 rounded-full flex items-center justify-center text-white"
        style={{ background: "#C0504D" }}
        aria-label={`Remove ${story.title}`}
      >
        <MinusCircle size={16} />
      </button>}
      {!archivedActions && canManage && <button
        onClick={(e) => { e.stopPropagation(); onEdit(story); }}
        className="absolute top-6 -right-2 w-6 h-6 rounded-full flex items-center justify-center bg-white shadow"
        aria-label={`Edit ${story.title}`}
      >
        <Pencil size={12} color="#666" />
      </button>}
    </div>
  );
}

function AddStoryCard({ onAdd }) {
  return (
    <button
      onClick={onAdd}
      className="rounded-xl border-2 border-dashed flex items-center justify-center"
      style={{ aspectRatio: "3/3.6", borderColor: "#D8CFC2", color: "#8C8C86" }}
    >
      <Plus size={28} />
    </button>
  );
}

// ---------- Add a Story modal ----------
const ADD_STORY_METHODS = [
  { key: "pdf", label: "Upload PDF", icon: FileText, iconColor: "#C0504D", accept: "application/pdf" },
  { key: "scan", label: "Scan Documents", icon: ScanLine, iconColor: "#4A4A4A", accept: "image/*" },
  { key: "ai", label: "Generate AI", icon: Sparkles, iconColor: "#8B6DD6", accept: null },
];

function AddStoryModal({ onCancel, onSubmit, language = "ENG" }) {
  const [method, setMethod] = useState(null);
  const [file, setFile] = useState(null);
  const [images, setImages] = useState([]);
  const [scanProgress, setScanProgress] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const [generation, setGeneration] = useState({
    topic: "",
    readingLevel: "Grade 3",
    paragraphCount: 6,
    questionCount: 5,
    moral: "",
  });
  const fileRef = useRef(null);

  const chooseMethod = (m) => {
    setMethod(m.key);
    setFile(null);
    setImages([]);
    setScanError("");
    if (m.accept) {
      setTimeout(() => fileRef.current?.click(), 0);
    }
  };

  const needsFile = method === "pdf" || method === "scan";
  const valid = method !== null
    && !scanning
    && (!needsFile || (method === "scan" ? images.length > 0 : Boolean(file)))
    && (method !== "ai" || Boolean(generation.topic.trim()));

  const updateGeneration = (field, value) => {
    setGeneration((current) => ({ ...current, [field]: value }));
  };

  const handleSubmit = async () => {
    if (!valid) return;
    if (method === "ai") {
      setScanning(true);
      setScanError("");
      try {
        await onSubmit({ method, generation });
      } catch (error) {
        setScanError(error.message || "Could not generate a story. Please try again.");
      } finally {
        setScanning(false);
      }
      return;
    }
    if (needsFile) {
      setScanning(true);
      setScanError("");
      setScanProgress(method === "pdf" ? "Opening PDF…" : "Preparing image scanner…");
      try {
        const extracted = method === "pdf" ? await extractPdfPages(file, setScanProgress, language) : await extractImagePages(images, setScanProgress, language);
        await onSubmit({ method, file: method === "scan" ? images[0] : file, ...extracted });
      } catch (error) {
        setScanError(error.message || "Could not read the selected files. Please try again.");
      } finally {
        setScanning(false);
      }
      return;
    }
    onSubmit({ method, file });
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center z-50"
      style={{ background: "rgba(60,50,45,0.35)" }}
    >
      <div
        className="rounded-3xl p-7 w-[480px] max-h-[90vh] overflow-y-auto"
        style={{ background: C.cream }}
      >
        <div
          className="flex items-center gap-2 text-xl font-bold mb-5"
          style={{ color: C.text }}
        >
          <img
            src="/UI_Designs/ANIMALS/K_Squirrel.png"
            alt="squirrel"
            className="w-8 h-8 object-contain"
          />
          Add a Story
        </div>

        <div className="grid grid-cols-3 gap-4">
          {ADD_STORY_METHODS.map((m) => {
            const Icon = m.icon;
            const selected = method === m.key;
            return (
              <button
                key={m.key}
                disabled={scanning}
                onClick={() => chooseMethod(m)}
                aria-pressed={selected}
                className="relative rounded-2xl py-6 flex flex-col items-center gap-2 transition-all"
                style={{
                  background: selected ? "#EAF7EE" : "#fff",
                  border: `${selected ? 3 : 2}px solid ${selected ? "#3D995A" : "#8FBF9F"}`,
                  boxShadow: selected ? "0 0 0 4px rgba(61,153,90,0.18), 0 6px 14px rgba(61,153,90,0.16)" : "none",
                  transform: selected ? "translateY(-2px)" : "none",
                }}
              >
                {selected && (
                  <span
                    className="absolute -top-3 -right-3 rounded-full p-1 text-white"
                    style={{ background: "#3D995A", border: `3px solid ${C.cream}` }}
                    aria-label="Selected"
                  >
                    <CheckCircle2 size={17} strokeWidth={3} />
                  </span>
                )}
                <Icon size={26} color={m.iconColor} />
                <span className="text-xs text-center" style={{ color: selected ? "#287A42" : C.text, fontWeight: selected ? 700 : 500 }}>
                  {m.label}
                </span>
              </button>
            );
          })}
        </div>

        {method === "scan" && !scanning && (
          <div className="mt-4 text-sm" style={{ color: C.text }}>
            <p>Add story and question pages. Drag images to arrange the reading order, or use the arrows. Click an image to enlarge it.</p>
            <ScanImageList images={images} setImages={setImages} />
            <button type="button" className="inline-flex items-center gap-1.5 rounded-full bg-[#EDA751] hover:bg-[#DF9844] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer transition-colors" onClick={() => fileRef.current?.click()}>
              <Plus size={14} aria-hidden="true" />
              Add images
            </button>
            <p className="mt-2 text-xs">Numbered questions with A–D choices are detected automatically. Review the text and select the correct answers before saving.</p>
          </div>
        )}
        {method === "pdf" && !scanning && (
          <div
  className="mt-4 flex items-center justify-center gap-2 text-sm"
  style={{
    color: file ? "#287A42" : C.textMuted,
    padding: "8px 0",
    background: "transparent",
    border: "none",
    borderRadius: "0",
    boxShadow: "none",
  }}
>
  {file && (
    <CheckCircle2
      size={18}
      color="#3D995A"
      className="shrink-0"
    />
  )}

  <span className="min-w-0">
    {file && <strong>Selected: </strong>}

    <span className={file ? "font-medium break-all" : ""}>
      {file ? file.name : "Choose a file to continue…"}
    </span>
  </span>
</div>
        )}
        {method === "ai" && (
          <div className="mt-4 rounded-2xl p-4 grid grid-cols-2 gap-3" style={{ background: "#fff", border: `1px solid ${C.cardBorder}` }}>
            <label className="col-span-2 text-xs font-semibold" style={{ color: C.text }}>
              Topic or theme
              <input
                value={generation.topic}
                onChange={(event) => updateGeneration("topic", event.target.value)}
                maxLength={180}
                placeholder="e.g. friendship, courage, caring for nature"
                className="mt-1 w-full rounded-lg px-3 py-2 text-sm outline-none font-normal"
                style={{ background: "#F6F3EE", border: `1px solid ${C.cardBorder}` }}
              />
            </label>
            <label className="text-xs font-semibold" style={{ color: C.text }}>
              Paragraphs
              <input
                type="number"
                min="3"
                max="15"
                value={generation.paragraphCount}
                onChange={(event) => updateGeneration("paragraphCount", event.target.value)}
                className="mt-1 w-full rounded-lg px-3 py-2 text-sm outline-none font-normal"
                style={{ background: "#F6F3EE", border: `1px solid ${C.cardBorder}` }}
              />
            </label>
            <label className="text-xs font-semibold" style={{ color: C.text }}>
              Questions
              <input
                type="number"
                min="3"
                max="10"
                value={generation.questionCount}
                onChange={(event) => updateGeneration("questionCount", event.target.value)}
                className="mt-1 w-full rounded-lg px-3 py-2 text-sm outline-none font-normal"
                style={{ background: "#F6F3EE", border: `1px solid ${C.cardBorder}` }}
              />
            </label>
            <label className="text-xs font-semibold" style={{ color: C.text }}>
              Lesson (optional)
              <input
                value={generation.moral}
                onChange={(event) => updateGeneration("moral", event.target.value)}
                maxLength={180}
                placeholder="e.g. honesty matters"
                className="mt-1 w-full rounded-lg px-3 py-2 text-sm outline-none font-normal"
                style={{ background: "#F6F3EE", border: `1px solid ${C.cardBorder}` }}
              />
            </label>
          </div>
        )}
        {scanning && (
          <div className="flex items-center justify-center gap-2 text-xs mt-3" style={{ color: C.textMuted }}>
            <Loader2 size={14} className="animate-spin" />
            {method === "pdf"
              ? scanProgress
              : method === "ai"
                ? "Generating your story and questions…"
                : scanProgress}
          </div>
        )}
        {scanError && (
          <div className="text-xs text-center mt-3" style={{ color: "#C0504D" }}>{scanError}</div>
        )}

        <input
          ref={fileRef}
          type="file"
          multiple={method === "scan"}
          disabled={scanning}
          accept={ADD_STORY_METHODS.find((m) => m.key === method)?.accept || undefined}
          className="hidden"
          onChange={(e) => {
            if (method === "scan") {
              const selected = Array.from(e.target.files || []);
              e.target.value = "";
              if (selected.some((image) => !image.type.startsWith("image/"))) {
                setScanError("Please choose image files only.");
                return;
              }
              setImages((current) => [...current, ...selected]);
              setScanError("");
              return;
            }
            const selectedFile = e.target.files?.[0] || null;
            if (method === "pdf" && selectedFile && !isPdfFile(selectedFile)) {
              setFile(null);
              setScanError("Please choose a PDF file.");
            } else {
              setFile(selectedFile);
              setScanError("");
            }
            e.target.value = "";
          }}
        />

        <div className="flex gap-3 mt-6">
          <button disabled={scanning} onClick={onCancel} className="flex-1 rounded-full py-2 font-medium" style={{ border: `1px solid ${C.cardBorder}`, color: C.text }}>
            Cancel
          </button>
          <button
            disabled={!valid}
            onClick={handleSubmit}
            className="flex-1 rounded-full py-2 font-semibold text-white flex items-center justify-center gap-2"
            style={{ background: valid ? "#EDA751" : "#EAD9BE" }}
          >
            {scanning && <Loader2 size={16} className="animate-spin" />}
            {method === "scan" ? (images.length ? `Scan ${images.length} image${images.length === 1 ? "" : "s"}` : "Choose Images") : needsFile && !file ? "Choose a File" : method === "ai" ? "Generate Story" : "Add Story"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Unified In-Place Story & Questions Modal ----------
function StoryEditModal({ story, onCancel, onSave, onRegenerateQuestions, onCheckStory }) {
  const [activeTab, setActiveTab] = useState("story");
  const [title, setTitle] = useState(story.title);
  const [editingTitle, setEditingTitle] = useState(false);
  const [pages, setPages] = useState(story.pages);
  const [questions, setQuestions] = useState(story.questions);
  const [deletePageTarget, setDeletePageTarget] = useState(null);
  const [coverImage, setCoverImage] = useState(story.coverImage || null);
  const [coverError, setCoverError] = useState("");
  const [processingCover, setProcessingCover] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState("");
  const [checkingStory, setCheckingStory] = useState(false);
  const [checkError, setCheckError] = useState("");

  const coverInputRef = useRef(null);
  const titleInputRef = useRef(null);
  const usesParagraphs = story.contentUnit === "paragraph";

  useEffect(() => {
    if (editingTitle) titleInputRef.current?.focus();
  }, [editingTitle]);

  const chooseCover = async (event) => {
    const selectedFile = event.target.files?.[0];
    event.target.value = "";
    if (!selectedFile) return;
    setProcessingCover(true);
    setCoverError("");
    try {
      setCoverImage(await prepareCoverImage(selectedFile));
    } catch (error) {
      setCoverError(error.message);
    } finally {
      setProcessingCover(false);
    }
  };

  const updatePage = (id, text) => setPages((prev) => prev.map((p) => (p.id === id ? { ...p, text } : p)));
  const addPage = () => setPages((prev) => [...prev, { id: Math.max(0, ...prev.map((p) => p.id)) + 1, text: "" }]);
  const confirmDeletePage = async () => {
    setPages((prev) => prev.filter((p) => p.id !== deletePageTarget.id));
    setDeletePageTarget(null);
    await liraAlert.fire({
      icon: "success",
      title: `The ${usesParagraphs ? "paragraph" : "page"} has been successfully removed`,
      confirmButtonText: "OK"
    });
  };

  const updateQuestion = (id, field, value) =>
    setQuestions((prev) => prev.map((q) => (q.id === id ? { ...q, [field]: value } : q)));
  const updateOption = (id, idx, value) =>
    setQuestions((prev) => prev.map((q) => (q.id === id ? { ...q, options: q.options.map((o, i) => (i === idx ? value : o)) } : q)));
  const addQuestion = () =>
    setQuestions((prev) => [...prev, { id: Math.max(0, ...prev.map((p) => p.id)) + 1, question: "", options: ["", "", "", ""], correct: null }]);
  const requestDeleteQuestion = async (question) => {
    const result = await liraAlert.fire({
      icon: "warning",
      title: "Remove this question?",
      text: `Question ${question.id} will be removed.`,
      showCancelButton: true,
      confirmButtonText: "Remove",
      cancelButtonText: "Cancel"
    });
    if (result.isConfirmed) {
      setQuestions((prev) =>
        prev
          .filter((q) => q.id !== question.id)
          .map((q, index) => ({ ...q, id: index + 1 }))
      );
      await liraAlert.fire({
        icon: "success",
        title: "The question has been successfully removed",
        confirmButtonText: "OK"
      });
    }
  };

  const regenerate = async () => {
    setRegenerating(true);
    setRegenerateError("");
    try {
      const regenerated = await onRegenerateQuestions({
        pages,
        language: story.lang,
        questionCount: Math.max(3, questions.length || 5),
      });
      setQuestions(regenerated);
    } catch (error) {
      setRegenerateError(error.message || "Could not regenerate the questions.");
    } finally {
      setRegenerating(false);
    }
  };

  const checkStory = async () => {
    setCheckingStory(true);
    setCheckError("");
    try {
      const issues = await onCheckStory({ pages, language: story.lang });
      const feedback = document.createElement(issues.length ? "ul" : "p");
      if (issues.length) {
        Object.assign(feedback.style, { textAlign: "left", listStyleType: "disc", paddingLeft: "1.5rem" });
        issues.forEach((issue) => {
          const item = document.createElement("li");
          item.textContent = issue;
          item.style.marginBottom = "0.75rem";
          feedback.appendChild(item);
        });
      } else {
        feedback.textContent = "No spelling or other issues found.";
      }
      await liraAlert.fire({
        title: "AI story review",
        html: feedback,
        confirmButtonText: "Back to story",
      });
    } catch (error) {
      setCheckError(error.message || "Could not check the story. Please try again.");
    } finally {
      setCheckingStory(false);
    }
  };

  const save = async () => {
    const hasQuestions = questions.some((question) => question.question?.trim());

    if (!hasQuestions) {
      setActiveTab("questions");
      await liraAlert.fire({
        icon: "warning",
        title: "Add at least one question",
        text: "This story needs at least one question before you can upload it.",
        confirmButtonText: "Review questions"
      });
      return;
    }

    const missingAnswerKeys = questions
      .map((question, index) => ({ question, number: question.id ?? index + 1 }))
      .filter(({ question }) => question.question?.trim() && !Number.isInteger(question.correct))
      .map(({ number }) => number);

    if (missingAnswerKeys.length > 0) {
      setActiveTab("questions");
      await liraAlert.fire({
        icon: "warning",
        title: "Complete the answer key first",
        text: `Select the correct answer for question${missingAnswerKeys.length === 1 ? "" : "s"} ${missingAnswerKeys.join(", ")} before uploading this story.`,
        confirmButtonText: "Review questions"
      });
      return;
    }

    await onSave({ ...story, title: title.trim(), coverImage, pages, questions });
  };

  return (
    <div className="fixed inset-0 flex items-center justify-center z-50" style={{ background: "rgba(60,50,45,0.35)" }}>
      <div className="rounded-3xl w-[520px] max-w-[calc(100vw-2rem)] max-h-[85vh] flex flex-col transition-all" style={{ background: C.cream }}>
        
        {/* ===================== VIEW 1: STORY CONTENT ===================== */}
        {activeTab === "story" && (
          <>
            <div className="p-6 pb-3">
              <div className="flex items-start gap-4 justify-between">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div
                    className="w-16 h-20 rounded-lg overflow-hidden shadow flex items-center justify-center shrink-0"
                    style={{ background: coverImage ? "#222" : story.cover }}
                  >
                    {coverImage
                      ? <img src={coverImage} alt={`${title} cover`} className="w-full h-full object-cover" />
                      : <FileText size={25} color={story.coverText} />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xl font-bold" style={{ color: C.text }}>Manage Stories</div>
                    {editingTitle ? (
                      <input
                        ref={titleInputRef}
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        onBlur={() => {
                          if (!title.trim()) setTitle(story.title);
                          setEditingTitle(false);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                          if (event.key === "Escape") {
                            setTitle(story.title);
                            setEditingTitle(false);
                          }
                        }}
                        maxLength={120}
                        className="mt-1 w-full rounded-md px-2 py-1 text-sm outline-none font-semibold"
                        style={{ background: "#fff", border: `1px solid ${C.cardBorder}`, color: "#C77C74" }}
                        aria-label="Story title"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setEditingTitle(true)}
                        className="mt-1 flex max-w-full items-center gap-1.5 text-left"
                        aria-label="Edit story title"
                      >
                        <span className="truncate text-sm font-semibold" style={{ color: "#C77C74" }}>{title}</span>
                        <Pencil size={13} color="#8A8178" className="shrink-0" />
                      </button>
                    )}
                  </div>
                </div>
                <span className="px-3 py-1 rounded-full text-xs font-bold text-white shrink-0" style={{ background: "#7FAE6C" }}>{story.badge}</span>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={chooseCover}
                />
                <button
                  type="button"
                  disabled={processingCover}
                  onClick={() => coverInputRef.current?.click()}
                  className="rounded-full px-4 py-2 text-xs font-semibold flex items-center gap-2"
                  style={{ background: "#fff", border: `1px solid ${C.cardBorder}`, color: C.text }}
                >
                  {processingCover ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                  {processingCover ? "Preparing…" : coverImage ? "Replace cover" : "Upload cover"}
                </button>
                {coverImage && (
                  <button
                    type="button"
                    onClick={() => { setCoverImage(null); setCoverError(""); }}
                    className="rounded-full px-3 py-2 text-xs font-semibold flex items-center gap-1"
                    style={{ background: "#fff", border: "1px solid #DFA5A2", color: "#A94844" }}
                  >
                    <X size={13} /> Remove
                  </button>
                )}
                <span className="text-[11px]" style={{ color: C.textMuted }}>JPG, PNG or WebP · max 8 MB</span>
              </div>
              {coverError && <div className="text-xs mt-2" style={{ color: "#C0504D" }}>{coverError}</div>}
              <p className="text-xs mt-2" style={{ color: C.textMuted }}>{story.description}</p>
              <div className="flex items-center justify-between gap-3 mt-3">
                <span className="text-sm font-semibold" style={{ color: C.text }}>
                  {pages.length} {usesParagraphs ? "paragraphs" : "pages"}
                </span>
                <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={checkStory}
                  disabled={checkingStory || !pages.some((page) => page.text?.trim())}
                  className="text-xs px-6 py-2 rounded-full font-semibold flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{ background: "#fff", border: "1px solid #A9B5AC", color: "#718878" }}
                >
                  {checkingStory && <Loader2 size={13} className="animate-spin" />}
                  {checkingStory ? "Checking..." : "Check with AI"}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("questions")}
                  className="text-xs px-4 py-2 rounded-full font-semibold flex items-center gap-1.5 shadow-sm"
                  style={{ background: "#fff", border: `1px solid ${C.cardBorder}`, color: C.text }}
                >
                  Manage Questions ({questions.filter((q) => q.question).length}) &rarr;
                </button>
                </div>
              </div>
              {checkError && <p role="alert" className="text-xs mt-2" style={{ color: "#C0504D" }}>{checkError}</p>}
            </div>

            <div className="flex-1 overflow-y-auto px-6">
              {pages.map((p, idx) => (
                <div key={p.id} className="relative rounded-xl p-4 mb-3" style={{ background: "#fff", border: `1.5px solid #9FD8E6` }}>
                  <div className="absolute -top-3 left-3 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white" style={{ background: "#8FCFE0" }}>
                    {usesParagraphs ? "P" : "P"}{idx + 1}
                  </div>
                  <button onClick={() => setDeletePageTarget({ id: p.id, index: idx + 1 })} className="absolute -top-2 -right-2 w-6 h-6 rounded-full flex items-center justify-center text-white" style={{ background: "#C0504D" }}>
                    <MinusCircle size={14} />
                  </button>
                  <textarea
                    value={p.text}
                    onChange={(e) => updatePage(p.id, e.target.value)}
                    rows={3}
                    className="w-full rounded-lg px-3 py-2 text-sm outline-none resize-none mt-2"
                    style={{ background: "#EFEFEF", color: C.text }}
                  />
                </div>
              ))}
              <button onClick={addPage} className="w-full rounded-full py-2 mb-4 text-sm font-medium border-2 border-dashed" style={{ borderColor: "#D8CFC2", color: C.textMuted }}>
                + Add {usesParagraphs ? "paragraph" : "page"}
              </button>
            </div>
          </>
        )}

        {/* ===================== VIEW 2: QUESTIONS (IN-PLACE SWITCH) ===================== */}
        {activeTab === "questions" && (
          <>
            <div className="p-6 pb-3">
              <div className="flex items-start justify-between">
                <div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("story")}
                    className="text-xs font-semibold flex items-center gap-1 mb-1.5 opacity-80 hover:opacity-100"
                    style={{ color: C.text }}
                  >
                    <ArrowLeft size={13} /> Back to Story Content
                  </button>
                  <div className="text-xl font-bold" style={{ color: C.text }}>Manage Questions</div>
                </div>
                <span className="px-3 py-1 rounded-full text-xs font-bold text-white" style={{ background: "#7FAE6C" }}>
                  {story.badge === "AI-generated" ? "AI-generated" : "Imported"}
                </span>
              </div>
              <div className="text-sm font-semibold mt-1" style={{ color: "#C77C74" }}>{title}</div>
              <p className="text-xs mt-2" style={{ color: C.textMuted }}>
                {story.badge === "AI-generated"
                  ? "These comprehension questions were generated automatically. Review before saving."
                  : "Review the question wording and select the correct answer for each option."}
              </p>
              <div className="flex items-center justify-between mt-3">
                <span className="text-sm font-semibold" style={{ color: C.text }}>{questions.length} questions</span>
                <button disabled={regenerating} onClick={regenerate} className="text-xs px-4 py-2 rounded-full font-semibold flex items-center gap-2" style={{ background: "#fff", border: `1px solid ${C.cardBorder}`, color: C.text, opacity: regenerating ? 0.7 : 1 }}>
                  {regenerating && <Loader2 size={13} className="animate-spin" />}
                  {regenerating ? "Generating…" : "Re-generate with AI"}
                </button>
              </div>
              {regenerateError && <div className="text-xs mt-2" style={{ color: "#C0504D" }}>{regenerateError}</div>}
            </div>

            <div className="flex-1 overflow-y-auto px-6 pt-3" style={{ scrollbarGutter: "stable" }}>
              {questions.map((q) => (
                <div key={q.id} className="relative rounded-xl p-4 mb-3" style={{ background: "#fff", border: `1.5px solid #9FD8E6` }}>
                  <div className="absolute -top-3 left-3 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white" style={{ background: "#8FCFE0" }}>
                    Q{q.id}
                  </div>
                  <button onClick={() => requestDeleteQuestion(q)} className="absolute -top-2 -right-2 w-6 h-6 rounded-full flex items-center justify-center text-white" style={{ background: "#C0504D" }}>
                    <MinusCircle size={14} />
                  </button>
                  <input
                    value={q.question}
                    onChange={(e) => updateQuestion(q.id, "question", e.target.value)}
                    placeholder="Type question here..."
                    className="w-full rounded-lg px-3 py-2 text-sm outline-none mt-2 mb-2"
                    style={{ background: "#CDEEF5", color: C.text }}
                  />
                  {q.options.map((opt, idx) => (
                    <div key={idx} className="flex items-center gap-2 mb-2">
                      <input
                        type="radio"
                        checked={q.correct === idx}
                        onChange={() => updateQuestion(q.id, "correct", idx)}
                        style={{ accentColor: "#4F84A3" }}
                      />
                      <input
                        value={opt}
                        onChange={(e) => updateOption(q.id, idx, e.target.value)}
                        placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                        className="flex-1 rounded-lg px-3 py-2 text-sm outline-none"
                        style={{ background: "#CDEEF5", color: C.text }}
                      />
                    </div>
                  ))}
                </div>
              ))}
              <button onClick={addQuestion} className="w-full rounded-full py-2 mb-4 text-sm font-medium border-2 border-dashed" style={{ borderColor: "#D8CFC2", color: C.textMuted }}>
                + Add questions manually
              </button>
            </div>
          </>
        )}

        {/* ===================== SINGLE CLEAN BOTTOM ACTION BAR ===================== */}
        <div className="flex gap-3 p-5 bg-white rounded-b-3xl border-t" style={{ borderColor: C.cardBorder }}>
          <button onClick={onCancel} className="flex-1 rounded-full py-2 font-medium" style={{ border: `1px solid ${C.cardBorder}`, color: C.text }}>
            Cancel
          </button>
          <button
            disabled={processingCover || regenerating || !title.trim()}
            onClick={save}
            className="flex-1 rounded-full py-2 font-semibold text-white"
            style={{ background: processingCover || regenerating || !title.trim() ? "#EAD9BE" : "#EDA751" }}
          >
            Save Changes
          </button>
        </div>
      </div>

      {deletePageTarget && (
        <DeleteConfirmModal
          title={`Remove this ${usesParagraphs ? "paragraph" : "page"}?`}
          subtitle={`${usesParagraphs ? "Paragraph" : "Page"} ${deletePageTarget.index} will be removed from your story.`}
          onCancel={() => setDeletePageTarget(null)}
          onConfirm={confirmDeletePage}
        />
      )}
    </div>
  );
}

function Stories({ currentTeacher }) {
  const [stories, setStories] = useState([]);
  const [lang, setLang] = useState("ENG");
  const [editTarget, setEditTarget] = useState(null);
  const [showAddStory, setShowAddStory] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const storyUrl = (id = "") => `${API_URL}/api/stories${id ? `/${id}` : ""}`;
  const teacherHeaders = () => ({ "X-Teacher-Id": currentTeacher?.id || "" });

  const loadStories = async (archived = false) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${storyUrl()}${archived ? "?archived=true" : ""}`, { headers: teacherHeaders() });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not load stories from the database."));
      const databaseStories = await response.json();
      setStories(databaseStories.map((story) => ({ ...story, id: story._id })));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadStories(); }, []);

  const toggleArchived = () => { const next = !showArchived; setShowArchived(next); loadStories(next); };
  const archivedStoryAction = async (story, permanent) => {
    if (permanent && !(await liraAlert.fire({ icon: "warning", title: "Permanently delete story?", text: "This cannot be undone.", showCancelButton: true, confirmButtonText: "Delete permanently" })).isConfirmed) return;
    try {
      const response = await fetch(`${storyUrl(story.id)}/${permanent ? "permanent" : "restore"}`, { method: permanent ? "DELETE" : "POST", headers: teacherHeaders() });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update archived story."));
      setStories((stories) => stories.filter((item) => item.id !== story.id));
    } catch (requestError) { await showError(requestError.message); }
  };

  const filtered = stories.filter((s) => s.lang === lang);

  const createStory = async ({ method, file, title: extractedTitle, pages: extractedPages, questions: extractedQuestions = [], generation }) => {
    let newStory;
    if (method === "pdf" || method === "scan") {
      let storyLanguage = lang;
      const storyText = (extractedPages || []).map((page) => page.text).join(" ");
      const detectedLanguage = detectStoryLanguage(storyText.trim() || extractedQuestions
        .map((question) => [question.question, ...question.options].join(" ")).join(" "));
      if (detectedLanguage && detectedLanguage !== lang) {
        const detectedLabel = detectedLanguage === "FIL" ? "Filipino" : "English";
        const selectedLabel = lang === "FIL" ? "Filipino" : "English";
        const choice = await liraAlert.fire({
          icon: "question",
          title: "Check story language",
          text: `This story appears to be ${detectedLabel}, but you selected ${selectedLabel}. Change its language to ${detectedLabel}?`,
          showDenyButton: true,
          showCancelButton: true,
          confirmButtonText: `Use ${detectedLabel}`,
          denyButtonText: `Keep ${selectedLabel}`,
          confirmButtonColor: "#3D995A",
          denyButtonColor: "#DC3545",
          customClass: {
            popup: "lira-sweet-alert",
            confirmButton: "lira-sweet-alert-button",
            denyButton: "lira-sweet-alert-button",
            cancelButton: "lira-sweet-alert-button",
          },
          cancelButtonText: "Back to upload",
          allowOutsideClick: false,
        });
        if (choice.isConfirmed) storyLanguage = detectedLanguage;
        else if (!choice.isDenied) return;
      }
      const name = file ? file.name.replace(/\.[^/.]+$/, "") : (method === "pdf" ? "Imported PDF" : "Scanned Document");
      const pages =
        extractedPages && extractedPages.length > 0
          ? extractedPages
          : [{ id: 1, text: method === "scan" ? "" : file ? `Content extracted from "${file.name}". Edit this page to add or fix the story text.` : "Edit this page to add your story content." }];
      newStory = {
        title: extractedTitle || name,
        lang: storyLanguage,
        badge: "Custom Story",
        cover: "linear-gradient(160deg,#E7D8EE 0%,#B79AC7 100%)",
        coverText: "#3A2A47",
        coverImage: null,
        description:
          method === "pdf"
            ? "The story pages and multiple-choice questions were pulled from your uploaded PDF. Review the extracted content and mark any correct answers that were not included in the document before assigning it to your class."
            : "Story text and detected multiple-choice questions were scanned from your images. Review the extracted content and select the correct answers before assigning it to your class.",
        pages,
        contentUnit: "page",
        questions: extractedQuestions,
      };
    } else {
      let generated;
      try {
        const generationResponse = await fetch(`${storyUrl()}/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...teacherHeaders() },
          body: JSON.stringify({ ...generation, language: lang }),
        });
        if (!generationResponse.ok) {
          throw new Error(await apiErrorMessage(generationResponse, "Could not generate a story."));
        }
        generated = await generationResponse.json();
      } catch (generationError) {
        setError(generationError.message);
        throw generationError;
      }
      newStory = {
        title: generated.title,
        lang,
        badge: "AI-generated",
        cover: "linear-gradient(160deg,#D7E7F5 0%,#9AB7D6 100%)",
        coverText: "#1E3A4A",
        coverImage: null,
        description: generated.description || "An AI-generated literacy story. Review all content before assigning it to your class.",
        contentUnit: "paragraph",
        pages: generated.pages,
        questions: generated.questions,
      };
    }
    setShowAddStory(false);
    setLang(newStory.lang);
    setEditTarget({ ...newStory, isNewStory: true });
  };

  const saveStory = async (updated) => {
    try {
      const { isNewStory, ...storyPayload } = updated;
      const response = await fetch(storyUrl(isNewStory ? "" : updated.id), {
        method: isNewStory ? "POST" : "PUT",
        headers: { "Content-Type": "application/json", ...teacherHeaders() },
        body: JSON.stringify(storyPayload),
      });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not update story."));
      const savedStory = await response.json();
      const story = { ...savedStory, id: savedStory._id };
      setStories((prev) => isNewStory
        ? [story, ...prev]
        : prev.map((existing) => (existing.id === story.id ? story : existing)));
      setEditTarget(null);
      await liraAlert.fire({
        icon: "success",
        title: isNewStory
          ? "New story has been added successfully"
          : "The story has been modified successfully",
        confirmButtonText: "OK"
      });
    } catch (requestError) {
      setError(requestError.message);
    }
  };

  const regenerateQuestions = async ({ pages, language, questionCount }) => {
    const response = await fetch(`${storyUrl()}/generate-questions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...teacherHeaders() },
      body: JSON.stringify({ pages, language, questionCount }),
    });
    if (!response.ok) {
      throw new Error(await apiErrorMessage(response, "Could not regenerate the questions."));
    }
    const result = await response.json();
    return result.questions;
  };

  const checkStory = async ({ pages, language }) => {
    const response = await fetch(`${storyUrl()}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...teacherHeaders() },
      body: JSON.stringify({ pages, language }),
    });
    if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not check the story."));
    const result = await response.json();
    return storyFeedbackIssues(result);
  };

  const confirmDeleteStory = async (storyToDelete) => {
    try {
      const response = await fetch(storyUrl(storyToDelete.id), { method: "DELETE", headers: teacherHeaders() });
      if (!response.ok) throw new Error(await apiErrorMessage(response, "Could not delete story."));
      setStories((prev) => prev.filter((story) => story.id !== storyToDelete.id));
      setEditTarget((prev) => (prev && prev.id === storyToDelete.id ? null : prev));
      await liraAlert.fire({
        icon: "success",
        title: "The story has been deleted successfully",
        confirmButtonText: "OK"
      });
    } catch (requestError) {
      setError(requestError.message);
      await showError(requestError.message);
    }
  };

  const requestDeleteStory = async (story) => {
    const result = await liraAlert.fire({
      icon: "warning",
      title: "Remove this story?",
      text: `${story.title} will be removed from your stories.`,
      showCancelButton: true,
      confirmButtonText: "Remove",
      cancelButtonText: "Cancel"
    });
    if (result.isConfirmed) await confirmDeleteStory(story);
  };

  return (
    <div>
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-3xl font-bold" style={{ color: C.text }}>Manage Stories</h1>
          <p className="text-sm mt-1" style={{ color: C.textMuted }}>Reading materials assigned to your class</p>
        </div>

        <div className="flex items-center gap-3">
          <ArchiveSwitch checked={showArchived} onChange={toggleArchived} />
          <div className="sm-lang-toggle" role="group" aria-label="Language filter">
            <button
              type="button"
              className={`sm-lang-option ${lang === 'ENG' ? 'is-active' : ''}`}
              onClick={() => setLang('ENG')}
            >
              ENG
            </button>
            <button
              type="button"
              className={`sm-lang-option ${lang === 'FIL' ? 'is-active' : ''}`}
              onClick={() => setLang('FIL')}
            >
              FIL
            </button>
          </div>
          <button
            type="button"
            disabled={showArchived}
            onClick={() => setShowAddStory(true)}
            className="px-5 py-2 rounded-full font-semibold whitespace-nowrap"
            style={{
              background: showArchived ? "#E5E7EB" : "#fff",
              border: `1px solid ${showArchived ? "#D1D5DB" : C.cardBorder}`,
              color: showArchived ? "#9CA3AF" : C.text,
              cursor: showArchived ? "not-allowed" : "pointer",
            }}
          >
            + Add story
          </button>
        </div>
      </div>

      <div className="grid mt-6 gap-6" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
        {filtered.map((story) => <StoryCover key={story.id} story={story} canManage={!showArchived && story.teacherId === currentTeacher?.id} onEdit={setEditTarget} onDeleteRequest={requestDeleteStory} archivedActions={showArchived ? { restore: (item) => archivedStoryAction(item, false), permanent: (item) => archivedStoryAction(item, true) } : null} />)}
        {!showArchived && <AddStoryCard onAdd={() => setShowAddStory(true)} />}
      </div>
      {loading && <div className="text-sm mt-4" style={{ color: C.textMuted }}>Loading stories from the database…</div>}
      {error && <div className="text-sm mt-4" style={{ color: "#C0504D" }}>{error}</div>}
      {!loading && !error && filtered.length === 0 && (
        <div className="text-sm mt-2" style={{ color: C.textMuted }}>No stories yet in this language — add one with the + card or Add story button.</div>
      )}

      {showAddStory && (
        <AddStoryModal language={lang} onCancel={() => setShowAddStory(false)} onSubmit={createStory} />
      )}
      {editTarget && (
        <StoryEditModal
          onCheckStory={checkStory}
          story={editTarget}
          onCancel={() => setEditTarget(null)}
          onSave={saveStory}
          onRegenerateQuestions={regenerateQuestions}
        />
      )}
    </div>
  );
}

export default function TeacherDashboard() {
  const navigate = useNavigate();
  const [page, setPage] = useState(() => getSavedPortalPage(
    "liraTeacherPortalPage",
    ["dashboard", "students", "flashcards", "stories"]
  ));
  const [students, setStudents] = useState([]);
  const [learnersLoading, setLearnersLoading] = useState(true);
  const [learnersError, setLearnersError] = useState("");
  const [selectedSection, setSelectedSection] = useState("");
  const currentTeacher = getSession()?.user;
  const [sections, setSections] = useState([]);
  const sectionName = selectedSection || sections[0]?.name || "";
  const sectionStudents = sectionName
    ? students.filter((student) => student.section === sectionName)
    : [];

  const loadLearners = async () => {
    setLearnersLoading(true);
    setLearnersError("");
    try {
      const headers = { "X-Teacher-Id": currentTeacher?.id || "" };
      const [learnersResponse, sectionsResponse] = await Promise.all([
        fetch(`${API_URL}/api/learners`, { headers }),
        fetch(`${API_URL}/api/sections`, { headers }),
      ]);
      if (!learnersResponse.ok) throw new Error(await apiErrorMessage(learnersResponse, "Could not load learners from the database."));
      if (!sectionsResponse.ok) throw new Error(await apiErrorMessage(sectionsResponse, "Could not load your sections."));
      const [learners, ownedSections] = await Promise.all([learnersResponse.json(), sectionsResponse.json()]);
      const databaseStudents = learners.map(learnerToStudent);
      const databaseSections = ownedSections
        .filter((section) => section?._id && section?.name)
        .map((section) => ({ id: section._id, name: section.name }));
      setStudents(databaseStudents);
      setSections(databaseSections);
      setSelectedSection((currentSection) => databaseSections.some((section) => section.name === currentSection) ? currentSection : (databaseSections[0]?.name || ""));
    } catch (requestError) {
      setLearnersError(requestError.message);
    } finally {
      setLearnersLoading(false);
    }
  };

  useEffect(() => { loadLearners(); }, []);
  useEffect(() => { savePortalPage("liraTeacherPortalPage", page); }, [page]);

  function handleLogout() {
    clearSavedPortalPage("liraTeacherPortalPage");
    endSession();
    // Replace the protected dashboard in history after ending the session.
    navigate("/login?portal=teacher", { replace: true });
  }

  function handleSectionDeleted(sectionId) {
    setSections((currentSections) => {
      const remainingSections = currentSections.filter((section) => section.id !== sectionId);
      setSelectedSection(remainingSections[0]?.name || "");
      return remainingSections;
    });
  }

  return (
    <div className="flex min-h-screen" style={{ background: `linear-gradient(160deg, #FBF6EC 0%, #F7E4D6 100%)`, fontFamily: "'Segoe UI', ui-sans-serif, system-ui" }}>
      <Sidebar page={page} setPage={setPage} onLogout={handleLogout} />
      <div className="flex-1 p-8 overflow-auto">
        {page === "dashboard" && (
          <Dashboard students={sectionStudents} sections={sections.map((section) => section.name)} sectionName={sectionName} onSectionChange={setSelectedSection} currentTeacher={currentTeacher} />
        )}
        {page === "students" && <Students students={sectionStudents} setStudents={setStudents} sections={sections} sectionName={sectionName} onSectionChange={setSelectedSection} onSectionDeleted={handleSectionDeleted} loading={learnersLoading} error={learnersError} onRefresh={loadLearners} currentTeacher={currentTeacher} />}
        {page === "flashcards" && <Flashcards currentTeacher={currentTeacher} />}
        {page === "stories" && <Stories currentTeacher={currentTeacher} />}
      </div>
    </div>
  );
}
