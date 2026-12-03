import type { SupportedLocale } from "../site/site.model.js";

export const ABOUT_SECTION_IDS = [
  "experience",
  "education",
  "pillars",
  "skills",
  "principles",
] as const;

export const ABOUT_SECTION_DEFAULTS = {
  en: {
    experience: {
      eyebrow: "01 / Career",
      title: "Experience & Journey",
      subtitle: "Chronological timeline across software engineering, design systems, and writing.",
      currentLabel: "Present",
    },
    education: {
      eyebrow: "02 / Academics",
      title: "Education",
      subtitle: "Academic foundation and continuous specialization.",
    },
    pillars: { eyebrow: "03 / Practice", title: "Core Disciplines" },
    skills: { eyebrow: "04 / Toolkit", title: "Skills & Stack" },
    principles: {},
  },
  bn: {
    experience: {
      eyebrow: "০১ / কর্মজীবন",
      title: "পেশাগত অভিজ্ঞতা",
      subtitle: "সফটওয়্যার ইঞ্জিনিয়ারিং, ডিজাইন সিস্টেম ও লেখালেখির ধারাবাহিক যাত্রা।",
      currentLabel: "চলমান",
    },
    education: {
      eyebrow: "০২ / শিক্ষাজীবন",
      title: "শিক্ষাগত যোগ্যতা",
      subtitle: "প্রাতিষ্ঠানিক শিক্ষা ও প্রযুক্তিগত ভিত্তি।",
    },
    pillars: { eyebrow: "০৩ / দক্ষতার ক্ষেত্র", title: "কাজের পরিধি" },
    skills: { eyebrow: "০৪ / প্রযুক্তি ও টুলস", title: "টেকনিক্যাল স্ট্যাক" },
    principles: {},
  },
} satisfies Record<SupportedLocale, Record<(typeof ABOUT_SECTION_IDS)[number], object>>;

export const BN_ABOUT_EXPERIENCE = [
  {
    id: "bn-exp-1",
    year: "২০২৫ — বর্তমান",
    role: "সিনিয়র ফুল-স্ট্যাক ডেভেলপার ও UI আর্কিটেক্ট",
    company: "স্বাধীন / ডিজিটাল প্রোডাক্ট ও ক্লায়েন্ট সলিউশন",
    location: "রিমোট / বাংলাদেশ",
    type: "পূর্ণকালীন / কন্ট্রাক্ট",
    current: true,
    description:
      "Next.js, TypeScript ও Tailwind CSS ব্যবহার করে স্কেলেবল ওয়েব অ্যাপ্লিকেশন, আধুনিক ডেভেলপার টুলিং এবং এডিটোরিয়াল ডিজাইন সিস্টেম নির্মাণ।",
    technologies: ["Next.js", "TypeScript", "Tailwind CSS", "React", "Node.js", "PostgreSQL"],
  },
  {
    id: "bn-exp-2",
    year: "২০২৪ — ২০২৫",
    role: "লেখক ও বিজ্ঞান বক্তা",
    company: "জ্ঞানকোষ প্রকাশনী",
    location: "ঢাকা, বাংলাদেশ",
    type: "প্রকাশিত কর্ম",
    current: false,
    description:
      "জনপ্রিয় বিজ্ঞানভিত্তিক বই 'এমন যদি হতো' রচনা ও প্রকাশ—যেখানে জ্যোতির্পদার্থবিদ্যা, পদার্থবিজ্ঞানের চিন্তাপরীক্ষা এবং কৌতূহলোদ্দীপক প্রশ্নের বৈজ্ঞানিক ব্যাখ্যা তুলে ধরা হয়েছে।",
    technologies: ["বই প্রকাশনা", "টেকনিক্যাল রাইটিং", "বিজ্ঞান গবেষণা", "এডিটোরিয়াল"],
  },
  {
    id: "bn-exp-3",
    year: "২০২১ — ২০২৪",
    role: "ফুল-স্ট্যাক ইঞ্জিনিয়ার",
    company: "প্রোডাক্ট স্টুডিও ও টেক এজেন্সি",
    location: "বাংলাদেশ ও রিমোট",
    type: "এজেন্সি ও ফ্রিল্যান্স",
    current: false,
    description:
      "React, React Native ও Node.js দিয়ে স্টার্টআপ ও বিভিন্ন প্রতিষ্ঠানের জন্য নির্ভরযোগ্য ওয়েব ও মোবাইল অ্যাপ্লিকেশন ডেভেলপমেন্ট।",
    technologies: ["React.js", "React Native", "Node.js", "Express", "MongoDB", "REST APIs"],
  },
  {
    id: "bn-exp-4",
    year: "২০১৯ — ২০২১",
    role: "ফ্রন্টএন্ড ডেভেলপার ও UI ডিজাইনার",
    company: "ক্রিয়েটিভ ডিজিটাল এজেন্সি",
    location: "ঢাকা, বাংলাদেশ",
    type: "প্রারম্ভিক কর্মজীবন",
    current: false,
    description:
      "স্থানীয় ব্যবসা ও ক্রিয়েটিভ স্টার্টআপগুলোর জন্য রেসপন্সিভ ইউজার ইন্টারফেস, ব্র্যান্ড আইডেন্টিটি ও ল্যান্ডিং পেজ ডিজাইন।",
    technologies: ["HTML5/CSS3", "JavaScript", "Figma", "UI/UX Design"],
  },
];

export const BN_ABOUT_EDUCATION = [
  {
    id: "bn-edu-1",
    year: "২০১৯ — ২০২৩",
    degree: "ব্যাচেলর অব সায়েন্স ইন কম্পিউটার সায়েন্স অ্যান্ড ইঞ্জিনিয়ারিং (B.Sc. in CSE)",
    institution: "বিশ্ববিদ্যালয় / ইঞ্জিনিয়ারিং ইনস্টিটিউট",
    location: "বাংলাদেশ",
    status: "স্নাতক সম্পন্ন",
    description:
      "কম্পিউটার সায়েন্সের মৌলিক বিষয়, সফটওয়্যার ইঞ্জিনিয়ারিং, অ্যালগরিদম, ডাটাবেজ সিস্টেম এবং হিউম্যান-কম্পিউটার ইন্টারঅ্যাকশন (HCI) নিয়ে অধ্যয়ন।",
    courses: ["Data Structures & Algorithms", "Software Architecture", "DBMS", "Web Engineering"],
  },
  {
    id: "bn-edu-2",
    year: "২০১৭ — ২০১৯",
    degree: "উচ্চ মাধ্যমিক সার্টিফিকেট (HSC) — বিজ্ঞান বিভাগ",
    institution: "বিজ্ঞান শাখা",
    location: "বাংলাদেশ",
    status: "কৃতিত্বের সাথে সম্পন্ন",
    description:
      "পদার্থবিজ্ঞান, উচ্চতর গণিত, রসায়ন ও তথ্য ও যোগাযোগ প্রযুক্তি (ICT)-তে দৃঢ় ভিত্তি গড়ে তোলা।",
  },
  {
    id: "bn-edu-3",
    year: "২০১৫ — ২০১৭",
    degree: "মাধ্যমিক স্কুল সার্টিফিকেট (SSC) — বিজ্ঞান বিভাগ",
    institution: "বিজ্ঞান শাখা",
    location: "বাংলাদেশ",
    status: "কৃতিত্বের সাথে সম্পন্ন",
    description:
      "বিজ্ঞান ও গণিতভিত্তিক মাধ্যমিক শিক্ষা এবং কম্পিউটার প্রোগ্রামিং ও সৃজনশীল ডিজাইনে প্রাথমিক আগ্রহ তৈরি।",
  },
];
