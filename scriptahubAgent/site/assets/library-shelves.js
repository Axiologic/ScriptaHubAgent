import { aiTechnology, scienceLearning, philosophy, society, politics, history, economy, classics, literaryGuides, scienceFiction, literaryFiction } from './i18n/locales/library-shelves.js';
// Keys, labels and accepted metadata values for the public library shelves.
const shelfById = new Map(Object.entries({
  "ai-technology": {
    labels: aiTechnology,
    aliases: ["AI", "Artificial intelligence", "AI systems & infrastructure", "Technology", "Computing"],
  },
  "science-learning": {
    labels: scienceLearning,
    aliases: ["Science", "Research", "Science & Research", "Education", "Learning", "Mathematics"],
  },
  "philosophy": {
    labels: philosophy,
    aliases: ["Philosophy"],
  },
  "society": {
    labels: society,
    aliases: ["Society", "Culture", "Sociology", "Society & Institutions", "Power, Institutions & Society"],
    fallback: true,
  },
  "politics": {
    labels: politics,
    aliases: ["Politics", "Political science", "Government"],
  },
  "history": {
    labels: history,
    aliases: ["History", "Historical studies", "Biography", "Biographies", "Archaeology"],
  },
  "economy": {
    labels: economy,
    aliases: ["Economy", "Economics", "Business", "Business & Startups", "Finance", "Startups", "Work"],
  },
  "classics": {
    labels: classics,
    aliases: ["Classic literature", "Classical literature"],
  },
  "literary-guides": {
    labels: literaryGuides,
    aliases: ["Literary guide", "Literary guides", "Literary criticism"],
  },
  "science-fiction": {
    labels: scienceFiction,
    aliases: ["SF", "Sci-fi", "Human & Philosophical SF", "Political & Social SF"],
  },
  "literary-fiction": {
    labels: literaryFiction,
    aliases: ["Fiction", "Literature", "Fantasy", "Horror", "Novel", "Novels"],
  },
}));

const normalise = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
const local = (value, language) => value?.[language] || value?.en || "";
const metadataKey = value => normalise(value).replace(/[-_]+/g, " ").trim().replace(/\s+/g, " ");
const shelves = [...shelfById.keys()];
const shelfLabel = (id, language) => {
  const labels = shelfById.get(id)?.labels;
  return labels?.[language] || labels?.en || id;
};

const shelfByMetadata = new Map();
for (const [id, { labels, aliases }] of shelfById) {
  for (const value of [...Object.values(labels), ...aliases, id]) {
    const key = metadataKey(value);
    const previous = shelfByMetadata.get(key);
    if (previous && previous !== id) throw new Error(`Ambiguous library shelf label: ${value}`);
    shelfByMetadata.set(key, id);
  }
}
const fallbackShelf = [...shelfById].find(([, definition]) => definition.fallback)[0];

function shelfFor(book) {
  for (const value of [book.genre, book.category, book.group]) {
    const shelf = shelfByMetadata.get(metadataKey(value));
    if (shelf) return shelf;
  }
  return fallbackShelf;
}

export { shelves, shelfLabel, local, normalise, shelfFor };
