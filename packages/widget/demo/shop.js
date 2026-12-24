globalThis.document.addEventListener("click", (event) => {
  if (event.target.closest("[data-accept]")) {
    event.target.closest(".cookies").remove();
  }
  if (event.target.closest("[data-next]")) {
    globalThis.history.pushState(null, "", "/difficile/suite");
    globalThis.document.title = "Contenu suivant";
    globalThis.document.querySelector("main").outerHTML = "<main><h1>Contenu suivant</h1><p>Le prix est de 42 euros.</p></main>";
  }
  if (event.target.closest("[data-empty]")) {
    globalThis.document.querySelector("main").outerHTML = "<section><h1>Sans contenu principal</h1></section>";
  }
  const button = event.target.closest("[data-ask]");
  if (!button || !globalThis.Wisp) {
    return;
  }
  globalThis.Wisp.sendMessage(`${button.dataset.ask} : `);
});
