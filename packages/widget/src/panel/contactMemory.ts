const digitsShownFirst = 2;
const digitsShownLast = 4;

export function isContact(contact: string): boolean {
  return /^(?:[^\s@]+@[^\s@]+\.[^\s@]+|\+?[\d .()-]{8,20})$/.test(contact);
}

/** A contact as a receipt shows it: enough to recognize it, too little to use it. */
export function hiddenContact(contact: string): string {
  if (contact === "") {
    return "";
  }
  const at = contact.lastIndexOf("@");
  if (at > 0) {
    return `${contact.slice(0, 1)}…${contact.slice(at)}`;
  }
  if (!isContact(contact)) {
    return `${contact.slice(0, 1)}…`;
  }
  const count = contact.replaceAll(/\D/g, "").length;
  let position = 0;
  return contact.replaceAll(/\d/g, (digit) => {
    position += 1;
    if (position <= digitsShownFirst || position > count - digitsShownLast) {
      return digit;
    }
    return "•";
  });
}

/*
 * The contact that the End User last sent to this site, kept in the storage
 * of the panel, which the site cannot read. Without storage, nothing is
 * remembered.
 */
export function contactMemory(installationID: string) {
  const key = `wispContact:${installationID}`;
  return {
    read: (): string => {
      try {
        return localStorage.getItem(key) ?? "";
      } catch {
        return "";
      }
    },
    write: (contact: string): void => {
      try {
        if (contact === "") {
          localStorage.removeItem(key);
          return;
        }
        localStorage.setItem(key, contact);
      } catch {
        return;
      }
    },
  };
}

export type ContactMemory = ReturnType<typeof contactMemory>;
