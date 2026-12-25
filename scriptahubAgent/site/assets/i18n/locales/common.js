import { shared } from '../shared.js';
export const homeLabels = shared["Home"];

export const createLabels = shared["Create"];

export const allBooksLabels = shared["All Books"];

export const legalFooterLabels = {
  en: { terms: "Terms", privacy: "Privacy", cookies: "Cookies", notice: "Legal notice", ai: "AI transparency" },
  fr: { terms: "Conditions", privacy: "Confidentialité", cookies: "Cookies", notice: "Mentions légales", ai: "Transparence IA" },
  de: { terms: "Nutzungsbedingungen", privacy: "Datenschutz", cookies: "Cookies", notice: "Impressum", ai: "KI-Transparenz" },
  es: { terms: "Condiciones", privacy: "Privacidad", cookies: "Cookies", notice: "Aviso legal", ai: "Transparencia de IA" },
  pt: { terms: "Termos", privacy: "Privacidade", cookies: "Cookies", notice: "Aviso legal", ai: "Transparência da IA" },
  it: { terms: "Termini", privacy: "Privacy", cookies: "Cookie", notice: "Note legali", ai: "Trasparenza IA" },
  ro: { terms: "Termeni", privacy: "Confidențialitate", cookies: "Cookies", notice: "Informații legale", ai: "Transparență AI" },
  pl: { terms: "Warunki", privacy: "Prywatność", cookies: "Pliki cookie", notice: "Informacje prawne", ai: "Przejrzystość AI" },
};

export const loginLabels = {
    en: ['Log in', 'Log out'], ro: ['Autentificare', 'Deconectare'],
    fr: ['Connexion', 'Déconnexion'], de: ['Anmelden', 'Abmelden'],
    es: ['Iniciar sesión', 'Cerrar sesión'], pt: ['Iniciar sessão', 'Terminar sessão'],
    it: ['Accedi', 'Esci'], pl: ['Zaloguj się', 'Wyloguj się'],
  };

export const accountLabels = { en: 'My account', ro: 'Contul meu', fr: 'Mon compte', de: 'Mein Konto', es: 'Mi cuenta', pt: 'A minha conta', it: 'Il mio account', pl: 'Moje konto' };

export const moreLabels = { en: "Show more", ro: "Arată mai multe", fr: "Afficher plus", de: "Mehr anzeigen",
  es: "Mostrar más", pt: "Mostrar mais", it: "Mostra altro", pl: "Pokaż więcej" };

export const errorLabels = { en: "The library could not be loaded.", ro: "Biblioteca nu s-a putut încărca.",
  fr: "La bibliothèque n’a pas pu être chargée.", de: "Die Bibliothek konnte nicht geladen werden.",
  es: "No se pudo cargar la biblioteca.", pt: "Não foi possível carregar a biblioteca.",
  it: "Non è stato possibile caricare la biblioteca.", pl: "Nie udało się wczytać biblioteki." };
