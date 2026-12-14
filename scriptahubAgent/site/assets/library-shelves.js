// Keys, labels and accepted metadata values for the public library shelves.
const shelfById = new Map(Object.entries({
  "ai-technology": {
    labels: {
      en: "AI and technology",
      ro: "AI și tehnologie",
      fr: "IA et technologie",
      de: "KI und Technologie",
      es: "IA y tecnología",
      pt: "IA e tecnologia",
      it: "IA e tecnologia",
      pl: "AI i technologia",
    },
    aliases: ["AI", "Artificial intelligence", "AI systems & infrastructure", "Technology", "Computing"],
  },
  "science-learning": {
    labels: {
      en: "Science and learning",
      ro: "Știință și învățare",
      fr: "Sciences et apprentissage",
      de: "Wissenschaft und Lernen",
      es: "Ciencia y aprendizaje",
      pt: "Ciência e aprendizagem",
      it: "Scienza e apprendimento",
      pl: "Nauka i edukacja",
    },
    aliases: ["Science", "Research", "Science & Research", "Education", "Learning", "Mathematics"],
  },
  "philosophy": {
    labels: {
      en: "Philosophy and meaning",
      ro: "Filosofie și sens",
      fr: "Philosophie et sens",
      de: "Philosophie und Sinn",
      es: "Filosofía y sentido",
      pt: "Filosofia e sentido",
      it: "Filosofia e significato",
      pl: "Filozofia i znaczenie",
    },
    aliases: ["Philosophy"],
  },
  "society": {
    labels: {
      en: "Society and culture",
      ro: "Societate și cultură",
      fr: "Société et culture",
      de: "Gesellschaft und Kultur",
      es: "Sociedad y cultura",
      pt: "Sociedade e cultura",
      it: "Società e cultura",
      pl: "Społeczeństwo i kultura",
    },
    aliases: ["Society", "Culture", "Sociology", "Society & Institutions", "Power, Institutions & Society"],
    fallback: true,
  },
  "politics": {
    labels: {
      en: "Politics and institutions",
      ro: "Politică și instituții",
      fr: "Politique et institutions",
      de: "Politik und Institutionen",
      es: "Política e instituciones",
      pt: "Política e instituições",
      it: "Politica e istituzioni",
      pl: "Polityka i instytucje",
    },
    aliases: ["Politics", "Political science", "Government"],
  },
  "history": {
    labels: {
      en: "History and biography",
      ro: "Istorie și biografii",
      fr: "Histoire et biographies",
      de: "Geschichte und Biografien",
      es: "Historia y biografías",
      pt: "História e biografias",
      it: "Storia e biografie",
      pl: "Historia i biografie",
    },
    aliases: ["History", "Historical studies", "Biography", "Biographies", "Archaeology"],
  },
  "economy": {
    labels: {
      en: "Economy and work",
      ro: "Economie și muncă",
      fr: "Économie et travail",
      de: "Wirtschaft und Arbeit",
      es: "Economía y trabajo",
      pt: "Economia e trabalho",
      it: "Economia e lavoro",
      pl: "Gospodarka i praca",
    },
    aliases: ["Economy", "Economics", "Business", "Business & Startups", "Finance", "Startups", "Work"],
  },
  "classics": {
    labels: {
      en: "Literary classics",
      ro: "Clasici literari",
      fr: "Classiques littéraires",
      de: "Literarische Klassiker",
      es: "Clásicos literarios",
      pt: "Clássicos literários",
      it: "Classici letterari",
      pl: "Klasyka literatury",
    },
    aliases: ["Classic literature", "Classical literature"],
  },
  "literary-guides": {
    labels: {
      en: "Books about books",
      ro: "Cărți despre cărți",
      fr: "Livres sur les livres",
      de: "Bücher über Bücher",
      es: "Libros sobre libros",
      pt: "Livros sobre livros",
      it: "Libri sui libri",
      pl: "Książki o książkach",
    },
    aliases: ["Literary guide", "Literary guides", "Literary criticism"],
  },
  "science-fiction": {
    labels: {
      en: "Science fiction",
      ro: "Science-fiction",
      fr: "Science-fiction",
      de: "Science-Fiction",
      es: "Ciencia ficción",
      pt: "Ficção científica",
      it: "Fantascienza",
      pl: "Fantastyka naukowa",
    },
    aliases: ["SF", "Sci-fi", "Human & Philosophical SF", "Political & Social SF"],
  },
  "literary-fiction": {
    labels: {
      en: "Fiction, fantasy and horror",
      ro: "Ficțiune, fantasy și horror",
      fr: "Fiction, fantastique et horreur",
      de: "Fiktion, Fantasy und Horror",
      es: "Ficción, fantasía y terror",
      pt: "Ficção, fantasia e terror",
      it: "Narrativa, fantasy e horror",
      pl: "Proza, fantasy i horror",
    },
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
