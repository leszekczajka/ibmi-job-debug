# Changelog

## Unreleased

- README: screenshots of a debug session, the Job Browser and a job log
- Examples in README, prompts and tests use neutral job and user names
- Setting `jobDebug.sshTunnel`: the debugger connects to the Debug Service through the SSH connection of Code for IBM i, so only SSH has to be open to IBM i (the SSH server must allow port forwarding). README: section Debugging through SSH
- Debugging a held job: IBM i does not allow it, so Debug This Job on a held job offers **Release and Attach** instead (it releases the job and attaches right away). README: section Debugging a held job
- SSH tunnel: a connection is closed the way the debugger closes it, so its last data still reaches the Debug Service, and the check that the SSH server forwards connections no longer opens a connection to the Debug Service (those were left open on IBM i, in CLOSE-WAIT)
- Attaching no longer saves open editors first: an untitled one in the active tab used to open Save As
- An attach that is still in progress is not started a second time (it used to open several sessions for the same job)

## 0.5.0

- Job Browser: **Recently ended** group lists your jobs that ended in the last hours (setting `jobDebug.endedJobsHours`, default 24, 0 hides it) and left spooled files or a job log behind; a red icon marks a job that ended in error, and the tooltip shows its times and end status. Show Job Log opens the QPJOBLOG spooled file, Show Spooled Files... and Copy Job ID work there too
- The settings `jobDebug.showAllUsers`, `jobDebug.jobTypes` and `jobDebug.excludeJobNames` also decide which ended jobs are listed; their descriptions say where each one applies
- Recently ended says whose jobs it lists (your user or all users) in its description, its tooltip and when it is empty, and how many once they are loaded. Whether a job ended in error comes from COMPLETION_STATUS alone (the end severity is the job's ENDSEV attribute, not a result, and is no longer shown)

## 0.4.0

- Job Browser: **Show Spooled Files...** lists the job's spooled files and opens the one you pick in an editor tab (text spooled files such as `*SCS`). **Job Debug: Show Spooled Files...** does it for a typed job ID, also of a job that has ended. Setting `jobDebug.spoolLines` (default 10000). The spool is shown as it is on IBM i, with nothing added in front, in its own language *IBM i Spooled File* without indent guides
- After a `D` or `F` reply (dump), Reply to Message offers **Show Spooled Files**, since the job usually ends and the dump is in its spooled files

## 0.3.7

- **Debug This Job** button (bug icon) in the job log and call stack tabs: attaches the debugger to the job the tab shows

## 0.3.6

- Job Browser: **Show Call Stack** opens the job's call stack in an editor tab (most recent call first, by thread; program, module, procedure, statement). IBM i system entries and the program entry procedures the compilers add (`_QRNP_PEP_…`, `_CL_PEP`) are hidden unless `jobDebug.callStackSystemEntries` is on
- A job's tooltip shows where its programs are now (`Now in: library/program module procedure (statement)`), read when you hover over it
- Job Browser: **End Job...** in a job's context menu, controlled (`*CNTRLD`, 30 seconds) or immediate (`*IMMED`), after a confirmation that shows the `ENDJOB` command

## 0.3.5

- **Show Job Log** (Job Browser, or **Job Debug: Show Job Log...** for a typed job ID): the job's log in a read-only editor tab, oldest first like DSPJOBLOG; commands the job ran, and for errors, inquiries and diagnostics the formatted help text. Refresh in the tab, setting `jobDebug.jobLogMessages` (default 500)

## 0.3.4

- A job that is being debugged in this window shows "debugging" and a debug icon (Job Browser and job list); instead of **Debug** it has **Stop Debugging**, and attaching to it again is refused, since a second attach breaks the first session
- The job list (Attach Debugger to Job...) closes when you click outside it, like other VS Code pickers
- Job Browser: **Hold Job** and **Release Job** in a job's context menu (`HLDJOB` / `RLSJOB`, after a confirmation); held jobs (HLD) have a pause icon

## 0.3.3

- The debugger uses the Code for IBM i connection password (`code-for-ibmi.getPassword`): Code for IBM i asks once per connection to allow Job Debug access, and no separate password is needed. If access is denied, the password is asked and kept in VS Code's secret storage as before
- Reply to Message sends a reply the message lists in its listed form when you type it in another case (`c` → `C`); other replies are sent as typed

## 0.3.2

- Reply to Message shows the message help as the system formats it: paragraphs and indented lines instead of the raw `&N`, `&P` and `&B` codes
- The reply box suggests the replies the message allows, as listed in its text (for example "Reply: C, G, D or F")

## 0.3.1

- Job Browser filters can be reordered: **Move Down** / **Move Up** buttons on a filter (also in its context menu), or drag a filter onto another one (it goes before it) or onto empty space (it goes last)
- When the Debug Server or Debug Service was found not running and you attach anyway, a failed attach no longer suggests entering the password again; it says which of them is not running
- The "not running" warning says when attaching anyway makes sense

## 0.3.0

- New **Job Browser** view in the IBM i side bar: active jobs by filter and subsystem. Default filters "Waiting for a reply (MSGW)" and "My jobs"; add, edit and delete your own (subsystems, users with `*CURRENT`, job names, statuses; `*` as a wildcard)
- Jobs in MSGW show the message they wait on (ID in the list, text in the tooltip)
- Job actions: **Debug** (attach the debugger), **Reply to Message...** for messages in QSYSOPR (shows the message and its help, asks for the reply and a confirmation, sends it with `SNDRPY`), **Copy Job ID**

## 0.2.0

First public version.

- **Job Debug: Attach Debugger to Job...**: pick an active job from a list and attach the IBM i debugger to it over the Code for IBM i connection, without `launch.json` and without pasting the job number
- The list shows recently debugged jobs first (remembered by job name and user, so the job's current number is found automatically), then jobs waiting for a reply (MSGW) with the message they wait on (from QSYSOPR or the job log), then the rest. A full job ID (`number/user/name`) can also be typed
- List buttons: refresh, only jobs in MSGW, your jobs (plus every MSGW job) / all users
- Start it from the Command Palette, the **Attach Debugger to IBM i Job** button in the Run section of the Run and Debug view, or the icon on the IBM i Debugger section
- The IBM i Debug Service password is asked once and kept in VS Code's secret storage; **Forget Saved Password** removes it
- Checks that the Debug Server and Debug Service are running before attaching
- Settings: `jobDebug.showAllUsers`, `jobDebug.jobTypes`, `jobDebug.excludeJobNames`, `jobDebug.recentCount`, `jobDebug.rememberPassword`
