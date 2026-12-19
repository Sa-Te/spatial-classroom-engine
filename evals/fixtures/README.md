# Evaluation fixtures

Ground truth lives here as JSON with explicit expected values. Structural
fixtures for tiers 0-3 exist, and `labelled/rubric_labels.json` holds the
labelled examples (10 per dimension) owned by named human calibration owner TJ
and approved 2026-12-19.

P5 ground-truth rule:

- Structural expectations (contract error codes, anchors, physics, citation
  ids) are derived from the code and owned by the tests.
- Pedagogical labels are owned by the named human calibration owner; no agent
  writes them.
- At least ten labelled examples per rubric dimension are required before any
  tier may be called an evaluation.
