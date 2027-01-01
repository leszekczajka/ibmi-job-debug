# Job Debug for IBM i

Attach the IBM i debugger to a job that is **already running** - for example a batch job stuck in **MSGW** - picked from a list, over your [Code for IBM i](https://marketplace.visualstudio.com/items?itemName=halcyontechltd.code-for-ibmi) connection.

Code for IBM i can debug a program it starts (batch) or one that hits a service entry point. To look into a job that is already running you would otherwise write an `attach` configuration in `launch.json` with the job number, which changes every time the job starts. This extension does it for you:

- **No job number to paste.** Pick the job from a list of active jobs.
- **Jobs waiting for a reply first**, with the message each one waits on (e.g. `RNQ0102 Attempt to divide by zero`).
- **Recently debugged jobs** are remembered by name and user, so the next time the job runs under a new number it is still at the top of the list.
- **No `launch.json`.** Host, user, port and certificate settings come from the Code for IBM i connection.
- **No separate password.** The debugger uses the Code for IBM i connection password: Code for IBM i asks you once per connection to allow Job Debug to use it. If you deny it, the password is asked once and kept in VS Code's secret storage (OS credential manager).

## Installation

- **VS Code:** install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=leszekczajka.ibmi-job-debug) (search for "Job Debug for IBM i" in the Extensions view).
- **VSCodium and other VS Code-compatible editors:** install from [Open VSX](https://open-vsx.org/extension/leszekczajka/ibmi-job-debug).
- **Offline:** download the `.vsix` file from [GitHub Releases](https://github.com/leszekczajka/ibmi-job-debug/releases), then Extensions → `...` → **Install from VSIX...**

## Usage

1. Connect to your IBM i in Code for IBM i and make sure the Debug Server and Debug Service are running (IBM i Debugger section).
2. Open the job list in any **one** of these ways:
   - Command Palette: **Job Debug: Attach Debugger to Job...**
   - Run and Debug view, Run section: the **Attach Debugger to IBM i Job** button (shown when the workspace has no `launch.json`)
   - Run and Debug view, **IBM i Debugger** section: the bug icon in the section header (shown when the section is expanded and you hover over it; during a debug session also on the Call Stack section)

   Or skip the list: in the [Job Browser](#job-browser), use **Debug** on a job.
3. Pick a job. You can filter by typing (name, user, number, status, program), or type a full job ID such as `282168/DV_PUB_SFT/PUB_STA`.

The debugger stops the job where it is and shows the current line. For a job in MSGW you see the statement it stopped on and its variables before you answer the message.

List buttons: refresh, only jobs in MSGW, and your jobs (plus every MSGW job) / all users.

## Job Browser

A **Job Browser** view in the IBM i side bar (with Object Browser) lists active jobs by **filter** and, under each filter, by **subsystem**.

- Two filters to start with: **Waiting for a reply (MSGW)** and **My jobs**. Add your own with **+**: a name and, each as a comma-separated list with `*` as a wildcard, subsystems, job users (`*CURRENT` = you), job names and statuses. Move a filter with its **Move Down** / **Move Up** buttons or by dragging it; edit or delete it from its context menu
- Jobs in MSGW have a warning icon, the message ID next to them and the message in the tooltip
- **Debug** (bug icon) attaches the debugger to the job, the same way as the command
- **Reply to Message...** (reply icon, jobs in MSGW whose message is in QSYSOPR): shows the message with its help text, asks for the reply, asks you to confirm and sends it (`SNDRPY`)
- **Show Job Log** opens the job's log in an editor tab, oldest first like DSPJOBLOG: commands the job ran, and for errors, inquiries and diagnostics the full help text (cause, recovery, possible replies). **Refresh** in the tab reads it again; **Job Debug: Show Job Log...** opens it for a typed job ID
- **Show Call Stack** opens the job's call stack in an editor tab, most recent call first, by thread: program, module, procedure and statement. IBM i's own entries (QSYS programs, licensed internal code) and compiler entry procedures (`_QRNP_PEP_…`, `_CL_PEP`) are hidden unless you turn on `jobDebug.callStackSystemEntries`. A job's tooltip also shows where its programs are now (`Now in: …`)
- **Recently ended** (below the filters) lists your jobs that ended in the last 24 hours and left spooled files or a job log behind, newest first, with a red icon for those that ended in error. The tooltip has the start and end times and how the job ended. **Show Job Log** opens the job's QPJOBLOG spooled file (or the job log, while it is still pending), and **Show Spooled Files...** lists the rest. Which jobs are listed follows the same settings as the job lists: `jobDebug.showAllUsers` (all users' jobs instead of yours), `jobDebug.jobTypes` and `jobDebug.excludeJobNames`. A job that ended without leaving anything behind can't be listed
- **Show Spooled Files...** lists the job's spooled files (name, number, pages, created, output queue) and opens the one you pick in an editor tab. It also works for a job that has ended: **Job Debug: Show Spooled Files...** takes a typed job ID. After you answer a message with `D` or `F` (dump), Job Debug offers to show the job's spooled files, where the dump is. Text spooled files (such as `*SCS`) can be shown
- Job log and call stack tabs have a **Debug This Job** button (bug icon) next to **Refresh**: it attaches the debugger to the job the tab shows
- **Hold Job** / **Release Job** in a job's context menu (`HLDJOB` / `RLSJOB`, after a confirmation); held jobs have a pause icon
- **End Job...** in a job's context menu: controlled (`ENDJOB OPTION(*CNTRLD) DELAY(30)`) or immediate (`OPTION(*IMMED)`), after a confirmation that shows the command
- **Copy Job ID**, **Refresh**, **Reset Filters to Defaults**

Filters are kept per system in VS Code, not on the IBM i.

## Debugging a held job

A held job (`HLD`) can be debugged from the point where it was held. Attaching to it finishes only when the job is released, because the job itself has to take the debugger in:

1. **Debug This Job** on the held job. Job Debug says that the job is held, and a notification stays on while the debugger waits.
2. Set your breakpoints in the source.
3. **Release** the job in the Job Browser. The debug session starts, and the job stops at the first breakpoint it reaches. Without a breakpoint it runs on.

## Debugging through SSH

The debugger normally connects to the Debug Service port on IBM i (8005 by default), so that port has to be open between your computer and IBM i, next to SSH. With the setting **Job Debug: Ssh Tunnel** (`jobDebug.sshTunnel`) Job Debug sends the debug session through the SSH connection that Code for IBM i already has, as `ssh -L` would: only SSH has to be open, and the Debug Service port can be closed to the network.

- The SSH server on IBM i must allow port forwarding (`AllowTcpForwarding` in `sshd_config`, on by default). If it doesn't, Job Debug says so when you attach.
- The Debug Service still has to run on IBM i: the tunnel replaces only the network path.
- Through the tunnel the Debug Service certificate is not checked against the system name (the session goes to `127.0.0.1`). The server has already been checked by SSH, with its host key, and the session is still encrypted with TLS inside the tunnel.

To see that a session goes through SSH, run this SQL while it is on: the remote address is `127.0.0.1` through the tunnel, and your computer's address without it.

```sql
SELECT REMOTE_ADDRESS, REMOTE_PORT FROM QSYS2.NETSTAT_INFO
  WHERE LOCAL_PORT = 8005 AND TCP_STATE = 'ESTABLISHED'
```

## Requirements

- [Code for IBM i](https://marketplace.visualstudio.com/items?itemName=halcyontechltd.code-for-ibmi) and [IBM i Debug](https://marketplace.visualstudio.com/items?itemName=IBM.ibmidebug)
- IBM i 7.3 or later, with current PTFs
- IBM i Debug Service PTFs, the Debug Server (`STRDBGSVR`) and the Debug Service running
- Authority to debug the job: for a job of another user, `*SERVICE` special authority (or the `QIBM_SERVICE_JOB` function usage) and authority to that user profile
- To answer a message from the Job Browser: authority to the QSYSOPR message queue; to hold, release or end another user's job: `*JOBCTL` special authority

## Settings

| Setting | Default | |
|---|---|---|
| `jobDebug.showAllUsers` | `false` | All users' jobs: Attach to Job starts with them (instead of yours plus MSGW), Recently ended lists them (instead of yours) |
| `jobDebug.jobTypes` | `BCH, BCI, INT, PJ` | Job types listed in Attach to Job, Job Browser filters and Recently ended |
| `jobDebug.excludeJobNames` | Code for IBM i, SSH and debugger jobs | Job names never listed (Attach to Job, Job Browser filters, Recently ended) |
| `jobDebug.recentCount` | `10` | Recently debugged jobs remembered per system and shown first (0 = off) |
| `jobDebug.callStackSystemEntries` | `false` | Show Call Stack also lists IBM i's own entries |
| `jobDebug.endedJobsHours` | `24` | How many last hours Recently ended covers; `0` hides it |
| `jobDebug.spoolLines` | `10000` | How many lines of a spooled file are read |
| `jobDebug.jobLogMessages` | `500` | How many of a job's newest messages Show Job Log reads |
| `jobDebug.sshTunnel` | `false` | Connect the debugger through the Code for IBM i SSH connection instead of the Debug Service port (see Debugging through SSH) |
| `jobDebug.rememberPassword` | `true` | When access to the connection password is denied: keep the typed password in secret storage; when off it is asked once per session |

Commands: **Forget Saved Password**, **Clear Recently Debugged Jobs**.

## License

MIT
