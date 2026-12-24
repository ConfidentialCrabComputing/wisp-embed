declare global {
  interface Window {
    wp?: { autosave?: { server?: { postChanged?: () => boolean } } };
  }
}

const rowChoice = 'input[name="post[]"]';
/** The fields that an approved change can move while the page is open. */
const followed = ["#_regular_price", "#_sale_price", "#_sale_price_dates_from", "#_sale_price_dates_to", "#_stock", "#title"];
let edited = false;

/** Notes that a person typed or chose something in the page itself. What they do in the drawer, or ticking a row of a list, does not count. */
export function watchEdits(drawer: HTMLElement): void {
  for (const type of ["input", "change"]) {
    document.addEventListener(
      type,
      (event) => {
        const { target } = event;
        const isRow = target instanceof Element && target.matches(rowChoice);
        if (event.isTrusted && target !== drawer && !isRow) {
          edited = true;
        }
      },
      true,
    );
  }
}

/** The visual editor lives in a frame of its own, so WordPress is asked about the title and the description. */
export function hasUnsavedEdits(): boolean {
  return edited || window.wp?.autosave?.server?.postChanged?.() === true;
}

/** Shows the approved values in the fields that the person did not touch, and leaves the others as they typed them. */
export async function refreshFields(): Promise<void> {
  const answer = await fetch(window.location.href, { credentials: "same-origin" });
  const page = new DOMParser().parseFromString(await answer.text(), "text/html");
  for (const selector of followed) {
    const mine = document.querySelector<HTMLInputElement>(selector);
    const fresh = page.querySelector<HTMLInputElement>(selector);
    if (mine && fresh && mine.value === mine.defaultValue) {
      mine.value = fresh.defaultValue;
      mine.defaultValue = fresh.defaultValue;
    }
  }
}

/** The products ticked in the list, in words for the Assistant. */
export function chosenRows(): string {
  const chosen = [...document.querySelectorAll<HTMLInputElement>(`#the-list ${rowChoice}:checked`)].slice(0, 20).map((box) => {
    const name = box.closest("tr")?.querySelector(".row-title")?.textContent?.trim() ?? "";
    return { productID: box.value, name };
  });
  if (document.querySelector("#the-list") === null) {
    return "";
  }
  if (chosen.length === 0) {
    return " None is ticked.";
  }
  return ` These are ticked, and a request that names no product is about them: ${JSON.stringify(chosen)}.`;
}
