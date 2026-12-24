const { document } = globalThis;
document.addEventListener("click", (event) => {
  const choice = event.target.closest("[data-choose]");
  if (!choice) {
    return;
  }
  document.querySelectorAll("[data-choose]").forEach((button) => button.setAttribute("aria-pressed", String(button === choice)));
  document.querySelectorAll("[data-animal]").forEach((panel) => {
    panel.hidden = panel.dataset.animal !== choice.dataset.choose;
  });
});
