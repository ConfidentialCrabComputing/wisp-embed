import { RecoveryKeyForm } from "./recoveryKeyForm.js";
import { RotationForm } from "./rotationForm.js";
import type { SignedConnection } from "./signedRequests.js";

export function EnrollmentKeyScreen({
  connection,
}: {
  connection: SignedConnection;
}) {
  return (
    <section className="single-screen" aria-label="Enrollment key">
      <div className="screen-heading">
        <h1>Enrollment key</h1>
      </div>
      <p className="helper-text">
        The enrollment key approves API keys and Members. Its private key stays
        in your files: this page reads it in your browser, signs the change and
        sends only public keys and signatures. The CLI does the same on your own
        machine.
      </p>
      <RecoveryKeyForm connection={connection} />
      <RotationForm connection={connection} />
    </section>
  );
}
