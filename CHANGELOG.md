# Changelog

## Unreleased

## 0.2.0

First public version.

- **Job Debug: Attach Debugger to Job...**: pick an active job from a list and attach the IBM i debugger to it over the Code for IBM i connection, without `launch.json` and without pasting the job number
- The list shows recently debugged jobs first (remembered by job name and user, so the job's current number is found automatically), then jobs waiting for a reply (MSGW) with the message they wait on (from QSYSOPR or the job log), then the rest. A full job ID (`number/user/name`) can also be typed
- List buttons: refresh, only jobs in MSGW, your jobs (plus every MSGW job) / all users
- Start it from the Command Palette, the **Attach Debugger to IBM i Job** button in the Run section of the Run and Debug view, or the icon on the IBM i Debugger section
- The IBM i Debug Service password is asked once and kept in VS Code's secret storage; **Forget Saved Password** removes it
- Checks that the Debug Server and Debug Service are running before attaching
- Settings: `jobDebug.showAllUsers`, `jobDebug.jobTypes`, `jobDebug.excludeJobNames`, `jobDebug.recentCount`, `jobDebug.rememberPassword`
