### Fixed

- An Antigravity reply no longer shows the text `<!-- GOAL_COMPLETE -->` or `<!-- GOAL_CANCELLED -->` after a
  `/goal` task. Antigravity writes this marker for itself. Before, it could also replace the whole reply, and
  the real answer was only in the steps.
