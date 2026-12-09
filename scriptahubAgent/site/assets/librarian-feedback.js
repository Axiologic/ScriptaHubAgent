(() => {
  "use strict";

  const root = document.querySelector("[data-librarian-content]");
  if (!root) return;

  const text = {
    en: {
      title: "Help shape the AI Librarian.", lead: "Tell us what was useful in your recommendations and what would make them better.",
      request: "What are you trying to read or understand?", requestHint: "A question, difficult topic, practical goal, preferred genre or unusual combination of interests…", expectations: "How should the Librarian work for you?", expectationsHint: "What should the Librarian explain or do differently?", send: "Send feedback",
    },
    fr: {
      title: "Aidez-nous à façonner le bibliothécaire IA.", lead: "Dites-nous ce qui vous a été utile et comment améliorer les recommandations.",
      request: "Que cherchez-vous à lire ou à comprendre ?", requestHint: "Une question, un sujet difficile, un objectif pratique, un genre ou une combinaison inhabituelle d’intérêts…", expectations: "Comment le bibliothécaire devrait-il fonctionner pour vous ?", expectationsHint: "Que devrait-il expliquer ou faire différemment ?", send: "Envoyer le retour",
    },
    de: {
      title: "Gestalten Sie den KI-Bibliothekar mit.", lead: "Was war an den Empfehlungen hilfreich und was können wir verbessern?",
      request: "Was möchten Sie lesen oder verstehen?", requestHint: "Eine Frage, ein schwieriges Thema, ein praktisches Ziel, ein Genre oder eine ungewöhnliche Kombination von Interessen…", expectations: "Wie soll der Bibliothekar für Sie arbeiten?", expectationsHint: "Was sollte der Bibliothekar erklären oder anders machen?", send: "Feedback senden",
    },
    es: {
      title: "Ayuda a diseñar el Bibliotecario IA.", lead: "Cuéntanos qué te resultó útil y cómo podemos mejorar las recomendaciones.",
      request: "¿Qué quieres leer o comprender?", requestHint: "Una pregunta, un tema difícil, un objetivo práctico, un género o una combinación inusual de intereses…", expectations: "¿Cómo debería trabajar para ti el Bibliotecario?", expectationsHint: "¿Qué debería explicar o hacer de otra manera?", send: "Enviar comentarios",
    },
    pt: {
      title: "Ajude a criar o Bibliotecário IA.", lead: "Diz-nos o que foi útil e como podemos melhorar as recomendações.",
      request: "O que você quer ler ou compreender?", requestHint: "Uma pergunta, tema difícil, objetivo prático, gênero ou combinação incomum de interesses…", expectations: "Como o Bibliotecário deveria funcionar para você?", expectationsHint: "O que deveria explicar ou fazer de forma diferente?", send: "Enviar feedback",
    },
    it: {
      title: "Aiutaci a progettare il Bibliotecario IA.", lead: "Dicci che cosa ti è stato utile e come potremmo migliorare i consigli.",
      request: "Che cosa vuoi leggere o comprendere?", requestHint: "Una domanda, un tema difficile, un obiettivo pratico, un genere o una combinazione insolita di interessi…", expectations: "Come dovrebbe lavorare per te il Bibliotecario?", expectationsHint: "Che cosa dovrebbe spiegare o fare diversamente?", send: "Invia feedback",
    },
    ro: {
      title: "Ajută-ne să construim Bibliotecarul AI.", lead: "Spune-ne ce ți-a fost util și cum putem îmbunătăți recomandările.",
      request: "Ce încerci să citești sau să înțelegi?", requestHint: "O întrebare, un subiect dificil, un scop practic, un gen preferat sau o combinație neobișnuită de interese…", expectations: "Cum ți-ai imagina Bibliotecarul?", expectationsHint: "Ce ar trebui să explice sau să facă diferit?", send: "Trimite feedback",
    },
    pl: {
      title: "Pomóż zaprojektować Bibliotekarza AI.", lead: "Powiedz nam, co było przydatne i jak możemy ulepszyć rekomendacje.",
      request: "Co chcesz przeczytać lub zrozumieć?", requestHint: "Pytanie, trudny temat, praktyczny cel, gatunek albo nietypowe połączenie zainteresowań…", expectations: "Jak powinien działać dla Ciebie Bibliotekarz?", expectationsHint: "Co powinien wyjaśnić lub zrobić inaczej?", send: "Wyślij opinię",
    },
  };

  const escape = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  const currentLanguage = () => text[document.documentElement.lang] ? document.documentElement.lang : "en";

  const backLabels = { en: "Back to recommendations", fr: "Retour aux recommandations", de: "Zurück zu den Empfehlungen",
    es: "Volver a las recomendaciones", pt: "Voltar às recomendações", it: "Torna ai consigli",
    ro: "Înapoi la recomandări", pl: "Wróć do rekomendacji" };
  const agreement = {en:"I accept the contribution agreement",ro:"Accept acordul de contribuție",fr:"J’accepte l’accord de contribution",de:"Ich akzeptiere die Beitragsvereinbarung",es:"Acepto el acuerdo de contribución",pt:"Aceito o acordo de contribuição",it:"Accetto l’accordo di contribuzione",pl:"Akceptuję umowę dotyczącą wkładu"};

  function render(language = currentLanguage()) {
    const words = text[language];
    const draft = root.querySelector("form");
    const initialQuery = new URLSearchParams(location.hash.slice(1)).get("request") || "";
    const request = draft?.elements.request.value ?? initialQuery;
    const expectations = draft?.elements.expectations.value ?? "";
    const back = initialQuery ? `index.html?lang=${language}${location.hash}` : `../index.html?lang=${language}#ask-librarian`;
    document.title = `${words.title} · ScriptaHub`;
    document.querySelector('meta[name="description"]')?.setAttribute("content", words.lead);
    root.innerHTML = `
      <section class="workflow-hero workflow-hero-compact">
        <div>
          <h1>${escape(words.title)}</h1>
          <p class="lead">${escape(words.lead)}</p>
        </div>
        <div class="workflow-back"><a class="button button-quiet" href="${escape(back)}">${escape(backLabels[language])}</a></div>
      </section>
      <section class="workflow-layout create-workflow-layout">
        <form class="workflow-form create-workflow-form" data-librarian-form>
          <div class="form-grid create-book-brief librarian-feedback-fields">
            <label class="form-field"><span>${escape(words.request)}<span class="required-indicator" aria-hidden="true"> *</span></span><textarea name="request" required placeholder="${escape(words.requestHint)}">${escape(request)}</textarea></label>
            <label class="form-field"><span>${escape(words.expectations)}<span class="required-indicator" aria-hidden="true"> *</span></span><textarea name="expectations" required placeholder="${escape(words.expectationsHint)}">${escape(expectations)}</textarea></label>
          </div>
          <div class="create-form-footer">
            <div>
              <label class="contract-accept"><input type="checkbox" name="agreement" required${draft?.elements.agreement.checked ? " checked" : ""}><span>${escape(agreement[language])} · <a href="../agreement/index.html?lang=${language}">ScriptaHub</a></span></label>
              <p class="workflow-status" data-librarian-status aria-live="polite"></p>
            </div>
            <button class="workflow-submit" type="submit">${escape(words.send)}</button>
          </div>
        </form>
      </section>`;
    root.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (!form.reportValidity()) return;
      const data = new FormData(form);
      const values = Object.fromEntries([...data].filter(([key]) => key !== 'agreement'));
      const status = root.querySelector('[data-librarian-status]');
      try {
        form.dataset.submissionId ||= await ScriptaContributionBridge.newSubmissionId();
        const metadata = {submissionId: form.dataset.submissionId, kind:'librarian-feedback', agreementVersion:await ScriptaContributionBridge.agreementVersion(), agreementAccepted:true, values, language};
        await globalThis.ScriptaContributionBridge.submitDirect(metadata, [], status, form.querySelector('button[type=submit]'));
      } catch (error) { status.textContent = error.message; }
    });
  }

  document.addEventListener("scriptahub:language", (event) => render(event.detail.language));
  render();
})();
