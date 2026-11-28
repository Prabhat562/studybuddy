require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const path = require("path");
const rateLimit = require("express-rate-limit");

const app = express();
app.set("trust proxy", 1);   // Render sits in front of the app, so the real visitor IP is used
app.use(express.json({ limit: "50kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---- Allowed values and settings ----
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const BRANCHES = ["CSE", "IT", "ECE", "EE", "ME", "CE", "Other"];
const YEARS = ["1st year", "2nd year", "3rd year", "4th year"];
const KINDS = ["group", "partner"];
const MODES = ["On campus", "Online"];
const STATUSES = ["open", "filled"];
const CONTACT_KEYS = ["phone", "email", "instagram", "linkedin"];

const EXPIRE_DAYS = 14;            // posts are deleted automatically after this many days
const HIDE_AT_REPORTS = 3;         // posts with this many reports are hidden from students
const SCHOLAR_RE = /^[A-Z0-9]{9,12}$/;

// ---- What one request looks like in the database ----
const PostSchema = new mongoose.Schema({
  name: { type: String, required: true },
  scholarNo: { type: String, default: "" },        // PRIVATE: never sent to the browser
  branch: { type: String, required: true },
  year: { type: String, required: true },
  kind: { type: String, required: true },
  subject: { type: String, required: true },
  about: { type: String, default: "" },
  days: { type: [String], default: [] },
  from: { type: String, required: true },
  to: { type: String, required: true },
  mode: { type: String, required: true },
  place: { type: String, default: "" },
  phone: { type: String, default: "" },            // saved only if the student ticked it
  email: { type: String, default: "" },
  instagram: { type: String, default: "" },
  linkedin: { type: String, default: "" },
  shareContacts: { type: [String], default: [] },  // which contacts are shown to students
  status: { type: String, default: "open" },
  reports: { type: Number, default: 0 },
  reportedBy: { type: [String], default: [] },     // PRIVATE: hashed reporter IDs
  ownerHash: { type: String, default: "" }         // PRIVATE: proves who posted it
}, { timestamps: true });

// Automatically delete each post 14 days after it was created
PostSchema.index({ createdAt: 1 }, { expireAfterSeconds: EXPIRE_DAYS * 24 * 60 * 60 });

const Post = mongoose.model("Post", PostSchema);

// Fields hidden from students / from admin
const ADMIN_FIELDS = "-scholarNo -ownerHash -reportedBy -__v";
const PUBLIC_FIELDS = "-scholarNo -ownerHash -reportedBy -reports -__v";

function hashText(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

// Removes private fields before sending a post anywhere
function safe(doc) {
  const o = doc.toObject ? doc.toObject() : doc;
  const { scholarNo, ownerHash, reportedBy, __v, ...rest } = o;
  return rest;
}

// Checks every field of a post. isEdit allows a blank scholar number (keeps the saved one).
function checkPost(body, isEdit) {
  const txt = (v, max) => String(v ?? "").trim().slice(0, max);
  const d = {
    name: txt(body.name, 40),
    scholarNo: txt(body.scholarNo, 12).toUpperCase(),
    branch: txt(body.branch, 10),
    year: txt(body.year, 12),
    kind: txt(body.kind, 10),
    subject: txt(body.subject, 60),
    about: txt(body.about, 200),
    days: Array.isArray(body.days) ? body.days.filter(x => DAYS.includes(x)) : [],
    from: txt(body.from, 5),
    to: txt(body.to, 5),
    mode: txt(body.mode, 12),
    place: txt(body.place, 80)
  };
  const timeOk = t => /^\d{2}:\d{2}$/.test(t);

  if (!d.name || !d.subject) return { error: "Please fill in your name and the subject or project." };

  // Scholar number: required when posting, and must match the college format
  if (!d.scholarNo) {
    if (!isEdit) return { error: "Please enter your scholar number." };
    delete d.scholarNo;   // keep the saved number
  } else if (!SCHOLAR_RE.test(d.scholarNo)) {
    return { error: "Scholar No must be 9 to 12 capital letters or digits, for example 26U020008." };
  }

  if (!BRANCHES.includes(d.branch)) return { error: "Please choose your branch." };
  if (!YEARS.includes(d.year)) return { error: "Please choose your year." };
  if (!KINDS.includes(d.kind)) return { error: "Please choose what you are looking for." };
  if (!MODES.includes(d.mode)) return { error: "Please choose where you will meet." };
  if (!d.days.length) return { error: "Choose at least one day you are free." };
  if (!timeOk(d.from) || !timeOk(d.to) || d.from >= d.to) return { error: "The end time must be later than the start time." };

  // Contact details
  const raw = {
    phone: txt(body.phone, 20).replace(/[\s-]/g, ""),
    email: txt(body.email, 80),
    instagram: txt(body.instagram, 100),
    linkedin: txt(body.linkedin, 150)
  };
  if (raw.phone && !/^\d{10}$/.test(raw.phone)) return { error: "Phone number must be exactly 10 digits." };
  if (raw.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.email)) return { error: "Please enter a valid email address." };
  if (raw.instagram) {
    raw.instagram = raw.instagram
      .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
      .replace(/[\/?#].*$/, "")
      .replace(/^@/, "");
    if (!/^[A-Za-z0-9._]{1,30}$/.test(raw.instagram)) {
      return { error: "Instagram: use your username (for example @my_name) or your profile link." };
    }
  }
  if (raw.linkedin) {
    if (!/^https?:\/\//i.test(raw.linkedin)) raw.linkedin = "https://" + raw.linkedin;
    if (!/^https?:\/\/([a-z]{2,3}\.)?linkedin\.com\/.+/i.test(raw.linkedin)) {
      return { error: "LinkedIn: paste your LinkedIn profile link (linkedin.com/in/...)." };
    }
  }

  // Only contacts that are ticked AND filled in are saved
  const wanted = Array.isArray(body.shareContacts) ? body.shareContacts : [];
  const shareContacts = CONTACT_KEYS.filter(k => wanted.includes(k) && raw[k]);
  if (!shareContacts.length) {
    return { error: "Tick 'Show to students' next to at least one contact you filled in." };
  }
  for (const k of CONTACT_KEYS) d[k] = shareContacts.includes(k) ? raw[k] : "";
  d.shareContacts = shareContacts;

  return { data: d };
}

// Find a post and make sure the sender owns it
async function getOwnedPost(req, res) {
  let post = null;
  try { post = await Post.findById(req.params.id); } catch (err) { post = null; }
  if (!post) { res.status(404).json({ error: "Request not found." }); return null; }
  const token = req.get("x-owner-token") || "";
  if (!token || hashText(token) !== post.ownerHash) {
    res.status(403).json({ error: "Only the person who posted this can change it." });
    return null;
  }
  return post;
}

// Checks the admin key (timing-safe comparison)
function isAdmin(req) {
  const key = process.env.ADMIN_KEY || "";
  const given = req.get("x-admin-key") || "";
  if (!key || !given) return false;
  const a = Buffer.from(key);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireAdmin(req, res, next) {
  if (!process.env.ADMIN_KEY) return res.status(503).json({ error: "ADMIN_KEY is not set on the server." });
  if (!isAdmin(req)) return res.status(403).json({ error: "Wrong admin key." });
  next();
}

// Rate limits
const createLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You have posted several requests in a short time. Please wait about 10 minutes and try again." }
});

const reportLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many reports from you in a short time. Please wait a few minutes." }
});

// ---- Public routes ----

// Get all posts that are not hidden (no private fields)
app.get("/api/posts", async (req, res) => {
  try {
    const posts = await Post.find({ reports: { $not: { $gte: HIDE_AT_REPORTS } } }, PUBLIC_FIELDS)
      .sort({ createdAt: -1 })
      .limit(500)
      .lean();
    res.json(posts);
  } catch (err) {
    res.status(500).json({ error: "Could not load posts." });
  }
});

// Create a request. The owner code is returned only once, to the poster.
app.post("/api/posts", createLimiter, async (req, res) => {
  const { data, error } = checkPost(req.body, false);
  if (error) return res.status(400).json({ error });
  try {
    const ownerToken = crypto.randomBytes(24).toString("hex");
    const post = await Post.create({ ...data, ownerHash: hashText(ownerToken) });
    res.status(201).json({ post: safe(post), ownerToken });
  } catch (err) {
    res.status(500).json({ error: "Could not save. Please try again." });
  }
});

// Edit a request (owner only)
app.put("/api/posts/:id", async (req, res) => {
  const { data, error } = checkPost(req.body, true);
  if (error) return res.status(400).json({ error });
  try {
    const post = await getOwnedPost(req, res);
    if (!post) return;
    post.set(data);
    await post.save();
    res.json({ post: safe(post) });
  } catch (err) {
    res.status(500).json({ error: "Could not update. Please try again." });
  }
});

// Mark as filled or open again (owner only)
app.patch("/api/posts/:id/status", async (req, res) => {
  const status = req.body.status;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status." });
  try {
    const post = await getOwnedPost(req, res);
    if (!post) return;
    post.status = status;
    await post.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Could not update status." });
  }
});

// Delete a request (owner only)
app.delete("/api/posts/:id", async (req, res) => {
  try {
    const post = await getOwnedPost(req, res);
    if (!post) return;
    await post.deleteOne();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Could not delete." });
  }
});

// Report a request. Each device (by IP) can report a post only once.
app.post("/api/posts/:id/report", reportLimiter, async (req, res) => {
  try {
    const reporter = hashText("ip:" + req.ip);
    const post = await Post.findOneAndUpdate(
      { _id: req.params.id, reportedBy: { $ne: reporter } },
      { $addToSet: { reportedBy: reporter }, $inc: { reports: 1 } },
      { new: true }
    );
    if (!post) {
      const exists = await Post.exists({ _id: req.params.id });
      if (!exists) return res.status(404).json({ error: "Request not found." });
      return res.status(409).json({ error: "You have already reported this request." });
    }
    res.json({ ok: true, reports: post.reports });
  } catch (err) {
    res.status(400).json({ error: "Invalid request." });
  }
});

// ---- Admin routes (only you, with the secret key) ----

// Checks the admin key when you log in on the page
app.post("/api/admin/check", requireAdmin, (req, res) => {
  res.json({ ok: true });
});

// All requests, including hidden and reported ones (no scholar number)
app.get("/api/admin/posts", requireAdmin, async (req, res) => {
  try {
    const posts = await Post.find({}, ADMIN_FIELDS).sort({ createdAt: -1 }).limit(1000).lean();
    res.json(posts);
  } catch (err) {
    res.status(500).json({ error: "Could not load posts." });
  }
});

// Remove any request
app.delete("/api/admin/posts/:id", requireAdmin, async (req, res) => {
  try {
    const result = await Post.deleteOne({ _id: req.params.id });
    if (!result.deletedCount) return res.status(404).json({ error: "Request not found." });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: "Invalid request ID." });
  }
});

// Clear reports (for example, after a false report)
app.patch("/api/admin/posts/:id/clear-reports", requireAdmin, async (req, res) => {
  try {
    const post = await Post.findByIdAndUpdate(req.params.id, { reports: 0, reportedBy: [] });
    if (!post) return res.status(404).json({ error: "Request not found." });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: "Invalid request ID." });
  }
});

const PORT = process.env.PORT || 3000;

mongoose.connect(process.env.MONGO_URI)
  .then(() => {
    console.log("Connected to database");
    app.listen(PORT, () => console.log("Server running on port " + PORT));
  })
  .catch(err => console.log("Database connection failed:", err.message));