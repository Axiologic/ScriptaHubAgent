const root = new URL('../', import.meta.url);

export async function catalogue(view, params = {}, signal) {
  const url = new URL('catalogue', root);
  url.searchParams.set('view', view);
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) value.forEach(item => url.searchParams.append(key, item));
    else if (value != null) url.searchParams.set(key, value);
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw Object.assign(new Error(`Catalogue request failed (HTTP ${response.status})`), { status: response.status });
  return response.json();
}

export async function librarianRecommendations(query, language, signal) {
  const response = await fetch(new URL('catalogue', root), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, language }), signal,
  });
  if (!response.ok) throw new Error(`Catalogue request failed (HTTP ${response.status})`);
  return response.json();
}
