export const TOOLKIT_GROUPS = [
  {
    group: 'Spec & ticket shaping',
    packages: ['tickets', 'spec-lint', 'coldstart'],
  },
  {
    group: 'Execution supervision & rails',
    packages: ['model-router', 'merge-forecast', 'rails-guard', 'build-gate', 'context-handoff', 'flail-detector', 'runner', 'fleet', 'autopilot'],
  },
  {
    group: 'Review evidence & calibration',
    packages: ['gate-manifest', 'hollow-test', 'prosecute', 'review-calibration'],
  },
  {
    group: 'Compounding defenses',
    packages: ['lesson-foundry', 'rejection-mining', 'backlog-groom'],
  },
  {
    group: 'Shared foundation',
    packages: ['cli', 'core', 'hook-engine', 'init'],
  },
];

export const ALL_PACKAGES = TOOLKIT_GROUPS.flatMap((g) => g.packages);
