'use client';

// The 16+ gate checkbox (P4-entry-client-gate). The checkbox is convenience:
// T45's server gate is the enforcement. This component only reports the checked
// value and accepts no prop that could pre-accept or disable the gate.

export interface AgeGateProps {
  readonly accepted: boolean;
  readonly onChange: (accepted: boolean) => void;
}

export function AgeGate({ accepted, onChange }: AgeGateProps) {
  return (
    <div>
      <label htmlFor="age-gate-accepted">I confirm I am 16 or older.</label>
      <input
        id="age-gate-accepted"
        type="checkbox"
        checked={accepted}
        onChange={(event) => onChange(event.target.checked)}
      />
      <p>The age gate is an attestation, not age verification. No date of birth is collected.</p>
    </div>
  );
}
