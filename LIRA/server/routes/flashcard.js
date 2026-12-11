const express = require("express");
const Flashcard = require("../models/Flashcard");
const Teacher = require("../models/Teacher");
const Learner = require("../models/Learner");
const Section = require("../models/Section");
const StoryResult = require("../models/StoryResult");

const router = express.Router();
const wordCount = (value) => String(value || "").trim().split(/\s+/).filter(Boolean).length;

async function currentTeacher(req, res) {
  const teacherId = req.get("X-Teacher-Id");
  if (!teacherId) {
    res.status(401).json({ message: "Please sign in as a teacher to manage flashcards." });
    return null;
  }
  const teacher = await Teacher.findById(teacherId).select("firstName lastName email active");
  if (!teacher || !teacher.active) {
    res.status(401).json({ message: "Your teacher account could not be verified." });
    return null;
  }
  return teacher;
}

async function ownerTeacherId(req, res) {
  if (req.get("X-Teacher-Id")) return (await currentTeacher(req, res))?._id;
  const learnerId = req.get("X-Learner-Id");
  if (!learnerId) {
    res.status(401).json({ message: "Please sign in to view flashcards." });
    return null;
  }
  const learner = await Learner.findById(learnerId).select("section sectionId");
  if (!learner) {
    res.status(401).json({ message: "Your learner account could not be verified." });
    return null;
  }
  const section = learner.sectionId
    ? await Section.findById(learner.sectionId).select("teacherId")
    : await Section.findOne({ name: learner.section }).collation({ locale: "en", strength: 2 }).select("teacherId");
  if (!section) {
    res.status(404).json({ message: "Your section could not be found." });
    return null;
  }
  return section.teacherId;
}

async function ownedFlashcard(req, res) {
  const teacher = await currentTeacher(req, res);
  if (!teacher) return null;
  const flashcard = await Flashcard.findOne({ _id: req.params.id, deletedAt: null });
  if (!flashcard) {
    res.status(404).json({ message: "Flashcard not found." });
    return null;
  }
  if (flashcard.isLibrary || !flashcard.teacherId || !flashcard.teacherId.equals(teacher._id)) {
    res.status(403).json({ message: "Only the teacher who uploaded this flashcard can change or delete it." });
    return null;
  }
  return flashcard;
}

function validated(body, partial = false) {
  const result = {};
  if (!partial || Object.hasOwn(body, "content")) {
    result.content = String(body.content || "").trim();
    if (!result.content) throw new Error("Flashcard text is required.");
    if (wordCount(result.content) > 250) throw new Error("Flashcards cannot exceed 250 words.");
  }
  if (!partial || Object.hasOwn(body, "category")) {
    if (!["easy", "medium", "hard"].includes(body.category)) throw new Error("Choose a valid difficulty.");
    result.category = body.category;
  }
  if (!partial || Object.hasOwn(body, "lang")) result.lang = body.lang === "FIL" ? "FIL" : "ENG";
  if (Object.hasOwn(body, "order")) result.order = Number.isFinite(Number(body.order)) ? Number(body.order) : 0;
  return result;
}

router.get("/", async (req, res) => {
  try {
    const teacherId = await ownerTeacherId(req, res);
    if (!teacherId) return;
    const archived = req.query.archived === "true";
    const query = archived ? {
      deletedAt: { $ne: null }, teacherId
    } : {
      deletedAt: null,
      $or: [
        { isLibrary: true },
        { teacherId }
      ]
    };
    if (["easy", "medium", "hard"].includes(req.query.category)) query.category = req.query.category;
    if (["ENG", "FIL"].includes(req.query.lang)) query.lang = req.query.lang;
    res.json(await Flashcard.find(query).setOptions({ withDeleted: archived }).sort({ category: 1, order: 1, createdAt: 1 }));
  } catch {
    res.status(500).json({ message: "Could not load flashcards." });
  }
});

router.get("/reading-status", async (req, res) => {
  try {
    const learnerId = req.get("X-Learner-Id");
    const learner = learnerId && await Learner.findById(learnerId).select("flashcardCompletedAt readingStartStatus readingStartStatusAt");
    if (!learner) return res.status(401).json({ message: "Please sign in again to check Story Mode." });
    const hasReadingAssessment = !learner.flashcardCompletedAt && await StoryResult.exists({ learnerId: learner._id });
    res.json({ storyUnlocked: Boolean(learner.flashcardCompletedAt || hasReadingAssessment), readingStartStatus: learner.readingStartStatus || null, readingStartStatusAt: learner.readingStartStatusAt || null });
  } catch {
    res.status(500).json({ message: "Could not check your Story Mode access." });
  }
});

router.post("/reading-status", async (req, res) => {
  try {
    const learnerId = req.get("X-Learner-Id");
    const outcome = req.body?.outcome;
    if (!learnerId || !["completed", "cannot_start_reading"].includes(outcome)) return res.status(400).json({ message: "A valid flashcard reading outcome is required." });
    const learner = await Learner.findById(learnerId);
    if (!learner) return res.status(401).json({ message: "Please sign in again to save your reading status." });
    const now = new Date();
    if (outcome === "completed") {
      learner.flashcardCompletedAt ||= now;
      learner.readingStartStatus = "completed";
      learner.readingStartStatusAt = now;
    } else if (!learner.flashcardCompletedAt) {
      const hasReadingAssessment = await StoryResult.exists({ learnerId: learner._id });
      if (!hasReadingAssessment) {
        learner.readingStartStatus = "cannot_start_reading";
        learner.readingStartStatusAt = now;
      }
    }
    await learner.save();
    const hasReadingAssessment = !learner.flashcardCompletedAt && await StoryResult.exists({ learnerId: learner._id });
    res.json({ storyUnlocked: Boolean(learner.flashcardCompletedAt || hasReadingAssessment), readingStartStatus: learner.readingStartStatus || null });
  } catch {
    res.status(500).json({ message: "Could not save your reading status." });
  }
});

router.post("/", async (req, res) => {
  try {
    const teacher = await currentTeacher(req, res);
    if (!teacher) return;
    const data = validated(req.body);
    if (!Object.hasOwn(req.body, "order")) data.order = await Flashcard.countDocuments({ teacherId: teacher._id, category: data.category, deletedAt: null });
    const flashcard = await Flashcard.create({
      ...data,
      teacherId: teacher._id,
      uploadedBy: [teacher.firstName, teacher.lastName].filter(Boolean).join(" ") || teacher.email
    });
    res.status(201).json(flashcard);
  } catch (error) {
    res.status(400).json({ message: error.message || "Could not create flashcard." });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const flashcard = await ownedFlashcard(req, res);
    if (!flashcard) return;
    Object.assign(flashcard, validated(req.body, true));
    res.json(await flashcard.save());
  } catch (error) {
    res.status(400).json({ message: error.message || "Could not update flashcard." });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const flashcard = await ownedFlashcard(req, res);
    if (!flashcard) return;
    flashcard.deletedAt = new Date();
    await flashcard.save();
    res.status(204).send();
  } catch {
    res.status(400).json({ message: "Could not delete flashcard." });
  }
});

async function ownedArchivedFlashcard(req, res) {
  const teacher = await currentTeacher(req, res);
  if (!teacher) return null;
  const flashcard = await Flashcard.findOne({ _id: req.params.id, teacherId: teacher._id, isLibrary: { $ne: true }, deletedAt: { $ne: null } }).setOptions({ withDeleted: true });
  if (!flashcard) res.status(404).json({ message: "Archived flashcard not found." });
  return flashcard;
}

router.post("/:id/restore", async (req, res) => {
  try {
    const flashcard = await ownedArchivedFlashcard(req, res);
    if (!flashcard) return;
    flashcard.deletedAt = null;
    res.json(await flashcard.save());
  } catch { res.status(400).json({ message: "Could not restore flashcard." }); }
});

router.delete("/:id/permanent", async (req, res) => {
  try {
    const flashcard = await ownedArchivedFlashcard(req, res);
    if (!flashcard) return;
    await flashcard.deleteOne();
    res.status(204).send();
  } catch { res.status(400).json({ message: "Could not permanently delete flashcard." }); }
});

module.exports = router;
