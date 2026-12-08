const resourcePolicy = "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; form-action 'none'";

export const bookDocumentCsp = resourcePolicy + "; base-uri 'none'";
// The reader adds a same-origin base for the book's relative resources.
export const embeddedBookCsp = resourcePolicy + "; base-uri 'self'";
