export function KeyFileHelp({ onReplaceKey }: { onReplaceKey: () => void }) {
  return (
    <details className="key-file-help">
      <summary>I cannot find my key file</summary>
      <ul>
        <li>
          Search your computer for <strong>enrollment-key.pem</strong>. It is often in the Downloads folder of the computer where you set up your company at Wisp.
        </li>
        <li>Did someone else set up Wisp? Then they have the file. Ask them to press Connect to Wisp in the shop themselves. A key file is never sent by e-mail.</li>
        <li>
          Is it lost? The second file that you kept, <strong>recovery-key.pem</strong>, makes a new one.{" "}
          <button type="button" className="text-button" onClick={onReplaceKey}>
            Make a new key file
          </button>
        </li>
      </ul>
    </details>
  );
}
