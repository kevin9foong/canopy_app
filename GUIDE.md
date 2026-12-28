# Canopy for Windows x64

This unsigned candidate is for local evaluation. Use a trusted build on Windows with ConPTY and the Microsoft Edge WebView2 Runtime. The installer bundles the WebView2 loader only. No account, project or agent is required for a terminal.

## Install and launch

In PowerShell, open the folder containing the installer and `SHA256SUMS`. Compare the hash below with the installer entry from a trusted build. A matching checksum alone cannot identify the publisher. Stop if the hash differs or you cannot establish the source. Leave Windows security protections enabled.

```powershell
$setups = @(Get-ChildItem -File -Filter 'Canopy-*-windows-x64-setup.exe')
if ($setups.Count -ne 1) { throw 'Use a folder with exactly one Canopy setup file.' }
$setup = $setups[0].FullName
Get-FileHash $setup -Algorithm SHA256
Get-Content .\SHA256SUMS
```

After checking the hash, run setup as your usual user. Keep the installer for removal.

```powershell
& $setup install
$app = "$env:LOCALAPPDATA\Programs\Canopy\canopy.exe"
& $app
```

To choose startup defaults, use `& $app --shell cmd.exe --cwd "$HOME"` when Canopy is fully stopped. Otherwise Canopy prefers PowerShell 7, then Windows PowerShell, then cmd, starting in your home folder. Use an existing directory and a trusted executable. Launching again with an owner already running reopens its workspace.

## Work in a terminal

| Action | Default keys or control |
| --- | --- |
| Open a new tab or switch tabs | Ctrl+Shift+T or Ctrl+Page Up / Page Down |
| Go through the tabs with the keyboard | Ctrl+Shift+S, or ⇧⌘S on macOS, goes to the current tab in the sidebar or in the tab strip. The arrow keys, Home and End move through the list, and Enter opens the tab. In the sidebar they also reach each folder and **New project…**. Press Shift+F10 on a tab for its menu, and Escape to go back to the terminal |
| See which tab wants you | A tab shows a circle that turns while work goes on in it, also when the tab is in view: an agent works, or a command has run for a second. A tab that is not in view shows a dot when its work is done: an agent ended its turn, or a command ended. It shows a bell when it needs attention: an agent waits for your answer, or a program rang the terminal bell. An agent that waits keeps its bell until it has the answer. The footer names the tab that needs attention, also when the tab is scrolled out of view. Select the name to go there. A tab that needs attention while Canopy is behind another app is marked also when its pane is in view, and bounces the Dock icon once on macOS or flashes the taskbar button on Windows. Canopy knows that an agent works, waits or is done when the agent reports its status with OSC 7501, as Claude Code and Codex do. It knows that a command ended when the shell marks its commands with OSC 133 C and its prompts with OSC 133 A. On macOS, zsh does that with no setup. In other shells a command shows no circle and no dot. A program that reads each key itself, such as vim, less, ssh or a Python prompt, shows no circle, and neither does a question for a password. On Windows only an agent shows the circle. |
| Open another window | On macOS press ⌘N. The window starts a shell in the project and folder of the current pane. On Windows, use **Move to new window** in Pane actions |
| Group work by folder | Choose **Projects** in the footer to show the sidebar, then **New project…** at its end. Ctrl+Shift+O, or ⇧⌘O on macOS, does the same from anywhere. The tabs of a project are listed under their folder. Select a folder to open a tab in it. A new tab from the keyboard or the plus button is in the same project and folder as the current tab. The pencil beside a project edits or deletes it |
| Split right or down | Ctrl+Shift+D or Ctrl+Shift+E |
| Focus, resize or zoom | Alt+Arrow, drag a divider or press Alt+Shift+Arrow, or press Ctrl+Shift+Z. Alt+Shift+= makes the panes equal |
| Move a pane | Ctrl+Shift+P, then choose a destination or **Move to new window** |
| Go back to the newest output | When you scrolled up, press the arrow in the corner of the pane, or Ctrl+Shift+End, or ⌘End on macOS. The arrow says **New output** when more came since |
| Copy selection or paste | Ctrl+Shift+C or Ctrl+Shift+V |
| Type the path of a file | Drag the file from another app onto a pane. The path is quoted for the shell, and that pane takes the keyboard |
| Change font size for one pane, or reset it | Ctrl+=, Ctrl+- or Ctrl+0 |
| Set the theme, colours, font, font size and cursor for every terminal | Ctrl+, or the sliders button in the footer opens **Settings**. On macOS press ⌘,. Changes apply at once and stay after a relaunch. **Colours** offers named sets of terminal colours, such as Dracula, Nord, Tokyo Night and Catppuccin, and the tab strip, the sidebar and the footer take their shade from the set. A dark window and a light window each keep their own choice. With a named set, Canopy raises text that is faint on its background to a contrast of 3 to 1, also where a program chooses the colour itself. The font field lists the common monospace fonts that the computer has, and takes the name of any other installed font. |
| Read terminal output with assistive technology | Ctrl+, opens **Settings** (⌘, on macOS). Turn on **Screen reader mode**, then press Escape. Only the active pane exposes rows and announces new output. Turn it off the same way. The setting stays for later launches. |
| Switch to a light background | Ctrl+, opens **Settings** (⌘, on macOS). Choose the **Light** theme, or **Match system** to follow the computer. It applies to every window and stays after a relaunch. |

In a build with shortcut settings, open **Keyboard shortcuts** with Ctrl+Shift+/ or the question mark in the terminal footer. Choose a letter for New tab, Pane actions, Split right, Split down or Zoom or restore. The modifier stays Ctrl+Shift. A letter already in use is unavailable. To swap two bindings, move one to a spare letter first. Changes apply across windows in the same profile. **Reset shortcuts** restores all five defaults. Press Escape to return to the terminal.

In pasted text, each control character other than a tab or an end of line becomes a space. A program that tells pasted text from typed text, as zsh does, then waits for your Enter. A program that does not runs each pasted line at once.

If a clipboard read stalls, open Find with Ctrl+Shift+F and press Esc to return to the terminal. Leaving the terminal cancels pending clipboard reads. Text already accepted for input stays queued.

Use Ctrl+Shift+F for a literal search in the current terminal. The search ignores case until you type a capital letter: `error` also finds `Error`, and `Error` finds only `Error`. It starts at the newest match, the one nearest to the live output. Enter goes to the previous, older match, Shift+Enter goes to the next, newer one, and Esc closes search. While search is open, Canopy highlights visible matches and selects the current one. The copy key takes that match, or the text you selected in the search field. A new pane size or font size keeps the current match, and the count follows new output. Search stays open while you use another app and closes when you click the terminal or another pane. When you reconnect to a running shell, Canopy restores up to 1,000 physical rows of scrollback within a 256 KiB limit. Wrapped lines can return as separate rows. Narrower panes can clip old lines. If a pattern of rows repeats after a history clear or reset, some newer rows may be hidden. Quit discards terminal history. Clearing scrollback hides prior rows from the restored view but does not securely erase the underlying memory.

Use Ctrl+Shift+R, or ⇧⌘R on macOS, to preview terminal text as a document. **Preview output** in the pane menu does the same. The preview shows the selection. When nothing is selected, it shows all that the last command printed, also the part that scrolled off the screen. While Claude Code or Codex runs in the pane, it shows the agent's last reply as the agent wrote it, with each code block and diagram whole, and the title says **Last reply**. The agent draws a reply on the terminal without its Markdown, so Canopy reads the reply from the session file that the agent keeps on this computer. It reads only the sessions of the folder that the pane is in, and it shows a reply only when that reply is the last thing that the agent said on the screen. After the agent says or does more, Preview shows the screen. Of an output longer than 5,000 lines it shows the last 5,000, and a note above them says that the start is cut. When you scrolled back above that output, while a command runs, and in a shell that does not mark its commands (zsh on macOS marks them), it shows the visible screen without the prompt line that holds the cursor. It lays out Markdown headings, lists, tables and task lists. A table wider than the document scrolls sideways. YAML front matter at the start of a document shows as a code block. Mermaid text is drawn as a diagram, with or without its code fence, and you can copy its source or its SVG. Each code block has a Copy button, and **Copy Markdown** copies the whole text without the screen's indent. The arrow beside it opens a menu. **Copy for Slack** and **Copy for Notion** copy the document so that it keeps its formatting when you paste it into that app. Slack has no headings or tables, so a heading is pasted as bold text and a table as columns in a code block. Web links open in your browser. Tags in the text are shown as text and never run. Esc closes the preview.

When Claude Code or Codex writes a Mermaid diagram in a reply, Canopy draws it in the terminal, over the rows of its text. Hold Ctrl, or ⌘ on macOS, and click the drawing to enlarge it in Preview, or choose **Enlarge**. **Source** shows the text again, and **Diagram** brings the drawing back. A selection and Find show the text too. A flowchart that runs down is drawn from left to right in the terminal when that makes it larger, and Preview shows it as the agent wrote it. Canopy reads the diagram from the session file of the agent, so it is whole also where the agent cuts a long line with `…`. A Mermaid text that no agent wrote, such as one in an editor, stays as text. When there is no room beside the drawing, **Enlarge** shows only while the pointer is over it.

To open a file that the output names, hold Ctrl, or ⌘ on macOS, and click its path. Preview shows Markdown files (`.md`, `.markdown`) as documents, Mermaid files (`.mmd`, `.mermaid`) as diagrams and images (`.png`, `.jpg`, `.gif`, `.webp`, `.svg`, `.bmp`, `.avif`) with a **Copy image** button. A Markdown document, and Markdown text from the terminal, also shows the images that it names from this computer, up to 24 of them. An image path that is not whole starts at the folder of the document. Canopy does not load an image from a web address: the document shows its name. When an image is damaged or cannot be read, Preview names the file. A link in the document to another file that Preview shows opens that file in the same dialog. A relative path starts at the folder of the pane. A program can also link its text to a file with OSC 8, and the same click opens that file. On macOS, hold ⌘ and click a marker such as `[Image #1]` to see the image that you pasted into Claude Code, before or after you send the message. It works while that Claude Code runs in the pane, and needs no setting. On Windows, Claude Code can link the `[Image #1]` below a sent message when its links are on: put `"env": { "FORCE_HYPERLINK": "1" }` in `~/.claude/settings.json`. The commands that Claude Code runs get this variable too. Preview does not open other file types, documents larger than 2 MB or images larger than 32 MB.

A program can also draw a picture in the pane. Canopy shows sixel images and the inline images of iTerm2 (PNG, JPEG and GIF, with no animation), which tools such as `imgcat` and `chafa -f sixel` print. On a display with two device pixels for each point, such as a Retina display, an inline image uses the device pixels, so a file with enough pixels shows sharp. A pane keeps 128 MB of pictures and lets the oldest go. The pictures of a session do not come back after Canopy restarts. On Windows, the console of Windows 10 and Windows Server 2022 passes an inline image to Canopy and drops a sixel image, so a sixel image does not show there.

Press Ctrl+Shift+Up or Ctrl+Shift+Down, or ⌘↑ and ⌘↓ on macOS, to jump to the previous or next prompt. The keys work when the shell marks its prompts with OSC 133 A. On macOS, zsh marks each prompt with no setup: Canopy starts zsh with one startup file of its own, and zsh then reads your files as usual. To turn these marks off, put `CANOPY_PROMPT_MARKS=off` in your `.zshrc`. Other shells mark their prompts when your profile sends the mark. Down after the last mark returns to live output. Canopy keeps up to 1,000 marks in the current view and drops them on reset or remount. In full-screen programs using the alternate buffer, or without usable marks, these keys still go to the terminal. Canopy does not change your shell profile.

A project has a name and a list of folders. When you leave the name empty, the project takes the name of its first folder. A full path in the name of a project with no folder becomes its folder. In the dialog, **Choose folders…** opens Finder on macOS, or Explorer on Windows, and adds the folders that you choose to the list. You can also type a full path and press Enter, or paste several paths, one on each line. The field completes a path as `cd` does in a terminal, on macOS and Windows: matching folders show while you type, and Tab completes the name. When more than one folder matches, Tab types what they have in common, then chooses the first. The arrow keys choose another, Enter takes it, and Escape closes the list. A path can start with `~`, your home folder. On Windows, both `\` and `/` work, and network paths such as `\\server\share` are not completed. The cross beside a folder takes it off the list.

Escape closes the dialog and keeps what you typed for the next time. **Cancel** discards it.

To change a project, choose the pencil beside its name in the sidebar. A project that has no folder yet shows **Add a folder…** there. A terminal stays in the project while the project lists its folder. When you remove the folder, the terminal moves to **No project** and keeps running. You can rename a project while one of its folders is missing. Task cards keep the project name that they were saved with.

To move a tab into a project, drag its row in the sidebar onto the project, or onto one of its folders. You can also choose **Move to “Project”** in the menu of the tab, which works in the tab strip and from the keyboard. On the project, the tab gets the folder that its shell is in, or else the first one. If the project has no folders yet, the folder that the shell is in becomes its first. Drag it onto **No project**, or choose **Move out of its project**, to take it out. Press Escape to cancel. The shells keep running and stay in their current folder. After you quit and open Canopy again, a terminal in a project starts inside its project folder.

To make the sidebar wider or narrower, drag the line at its edge. The panel of a task on the **Tasks** page has the same line. From the keyboard, press Tab until the line is marked, then use the arrow keys. Canopy keeps each width after a relaunch, and a double-click on the line brings the first width back.

With no tab open, the sidebar still lists your projects. Choose a folder there to start in it, or press the sidebar key to hide the list.

To put the tabs of a folder in another order, drag a row up or down in the sidebar. A line shows where the tab goes.

To delete a project, choose the pencil, then **Delete project…**. Its terminals keep running and move to **No project**. The folders and their files stay on your computer.

**Close the window** to leave shells and queued work running. Launch Canopy again to reconnect. **Close pane** ends that shell. On macOS, a shell that waits at its prompt closes at once. A shell that runs a program asks first, and **End session** stops the shell and its processes. On Windows, Canopy asks each time. On macOS, a shell that exits closes its pane: type `exit` or press Ctrl+D at an empty prompt. A session that had ended before the window opened stays, and shows **Session ended**. On Windows, the pane of a shell that exits stays until you close it. **Quit** ends all sessions across windows. On Windows, Ctrl+Shift+Q focuses Quit and Enter activates it. On macOS, choose **Quit Canopy** in the menu bar or press ⌘Q. While a shell runs a program, or the queue runs a task, Canopy asks first: Enter quits, and Esc keeps Canopy open. When every shell waits at its prompt, Canopy quits at once, and the next launch opens the same tabs in the same folders. If Canopy cannot save the tabs, it stays open and says so, and **Quit without saving** ends it. Finish or stop active work first.

## Use Canopy on macOS

To install the app, see [Install](README.md#install). Canopy starts your login shell, so your prompt, your aliases and your `PATH` are the ones you have in other terminals. With two or more tabs, a tab strip shows at the top of the window, as in a browser: drag a tab to move it, and select the plus button for a new tab. Right-click a tab, or press Shift+F10 on it, for its menu: **Close tab**, **Close other tabs** and **Close tabs to the right**. A row of the sidebar does what a tab does: right-click it for the same menu, where **Close tabs below** closes the tabs under it, double-click it to name the tab, and middle-click it or select its cross to close the tab. Canopy asks one time before it ends shells that run a program. To get a closed tab back, press ⇧⌘T or choose **Reopen closed tab** in the menu, as in a browser. ⌥⌘W closes the whole tab with every pane in it, and ⇧⌘W closes the window. The tab returns to its place with the same split, the keyboard is in the pane that had it, and each pane starts a new shell in the folder that its old shell was in. The old shells and their output do not come back. Canopy remembers the last ten closed tabs of a window until the window closes. A tab whose shell ended by itself, as after `exit`, is not one of them. A tab shows the title that its program reports. To give a tab a name of your own, double-click the tab, or choose **Rename tab…** in its menu or in the pane menu. The name stays until you rename the tab with an empty name, and it is there after a relaunch. When the program reports none, the tab shows the name of the folder that the shell is in, and `~` for your home folder.

<!-- mac-keys -->
| Action | Keys |
| --- | --- |
| Tasks | ⇧⌘B |
| New task from selection | ⇧⌘N |
| New tab | ⌘T |
| Reopen closed tab | ⇧⌘T |
| Close tab | ⌥⌘W |
| New window | ⌘N |
| Close window | ⇧⌘W |
| Previous tab | ⇧⌘[ |
| Next tab | ⇧⌘] |
| Move tab back | ⌃⇧Page Up |
| Move tab forward | ⌃⇧Page Down |
| Go to tab 1 to 8 | ⌘1 – ⌘8 |
| Last tab | ⌘9 |
| New project | ⇧⌘O |
| Show or hide projects | ⌘B |
| Go to the list of tabs | ⇧⌘S |
| Settings | ⌘, |
| Keyboard shortcuts | ⌘/ |
| Pane actions | ⌃⇧P |
| Split right | ⌘D |
| Split down | ⇧⌘D |
| Focus adjacent pane | ⌥⌘Arrow |
| Previous pane | ⌘[ |
| Next pane | ⌘] |
| Zoom or restore | ⇧⌘↩ |
| Close pane | ⌘W |
| Resize pane | ⌃⌘Arrow |
| Make panes equal | ⌃⌘= |
| Resize focused divider | Arrow keys |
| Find | ⌘F |
| Find next | ⌘G |
| Find previous | ⇧⌘G |
| Preview output | ⇧⌘R |
| Previous marked prompt | ⌘↑ |
| Next marked prompt | ⌘↓ |
| Copy selection | ⌘C |
| Paste | ⌘V |
| Select all | ⌘A |
| Clear scrollback | ⌘K |
| Scroll to top | ⌘Home |
| Scroll to bottom | ⌘End |
| Increase font size | ⌘= |
| Decrease font size | ⌘- |
| Reset font size | ⌘0 |
| Start or end of line | ⌘← / ⌘→ |
| Delete to start of line | ⌘⌫ |
<!-- /mac-keys -->

A key with a punctuation mark is the key that prints that mark on your keyboard, on any layout. Where a mark needs Option, such as `]` on a German keyboard, use ⌥⌘ and an arrow key to move between panes. Most of the Ctrl+Shift keys in [Work in a terminal](#work-in-a-terminal) work on macOS too. ⌘W closes the dialog or the agent usage panel that is open, if there is one. Keys that a shell needs, such as Ctrl+C, Ctrl+D and Option+Arrow, go to the shell. ⌥← and ⌥→ move by word. ⌥⌫ deletes the word before the cursor, and ⌥⌦ the word after it. ⇧↩ adds a line to the message that you write in Claude Code or Codex. In a shell it runs the command, as ↩ does.

## See how much agent usage is left

The terminal footer shows what is left of each agent's usage limit, for example **Codex 91%**. Each bar beside the name is one limit window. The number is the window that will run out first, and it turns amber at 25% and red at 10%. Select the meter to see each window and when it starts again. Escape closes that panel, and so does the key that closes a pane. The footer has no meter when no agent has reported a limit on this computer.

| Agent | Where the numbers come from |
| --- | --- |
| Codex | The newest session log in the Codex folder. Codex writes its limits there after each reply. |
| Claude Code, on macOS | Claude Code gives its limits only to a status line command. Select the meter, then **Show Claude usage**. Canopy adds a `statusLine` entry to the Claude Code settings file. The command saves the limits in the Canopy profile folder and shows nothing in Claude Code. The first numbers arrive with the next reply in Claude Code. **Stop reading Claude usage** removes the entry. |

Canopy does not offer **Show Claude usage** when Claude Code already has a status line, and it never replaces one. Claude Code reports limits only for a subscription plan.

A model with a limit of its own, such as Claude Fable, has its own bar, and its own name and rows in the panel. The agent names these models, so the rows change when the limits of your plan do. The number in the footer does not count them, because the agent still works with another model.

Canopy reads no credentials and sends no request for these numbers. To get the limits of single models, on macOS, it starts your own Claude Code or Codex in the background, at most once in five minutes each and only after that agent did new work. The agent then asks its server. No model runs, and this uses none of your limit. For Claude Code, this needs **Show Claude usage** to be on. The other numbers are as old as the last reply of the agent, and the panel shows that age. A window whose reset time has passed shows as 100% left.

## Run tasks

A task is one agent, or one command, with one job. Press Ctrl+Shift+B, or ⇧⌘B on macOS, or choose **Tasks** in the footer. The page shows the tasks of one project. Each task starts with a fresh context.

**Treat every prompt and command as code that runs with your account's permissions.** Read text that you paste before you run it.

1. Choose **New task**, or press N. Say what the agent should do, choose what runs it and in which folder. The name comes from the first line. Ctrl+Shift+N in a terminal, or ⇧⌘N on macOS, starts a task from the selected text.

   On macOS, the prompt completes as the tool that runs it does. For Claude Code, type `/` at the start for a skill or command. For Codex, type `$` for a skill. For both, type `@` for a file. For a command, press Tab: Canopy asks your own zsh, with your startup files, and does not run the text. Another login shell has no completion here. Choose with the arrow keys and Enter or Tab, or press Escape to close the list.

   On macOS, paste an image into the prompt to send it to Claude Code or Codex with the text. A marker such as `[Image #1]` shows where you pasted it, so you can write "make [Image #1] look like [Image #2]". You can move a marker like other text. The image shows under the prompt with its number, and removing it there also removes its marker. When you delete only the marker, the agent still gets the image. In a command, which can also take images on Windows, a pasted image is the path of its file, for example `sips -g pixelWidth /path/to/image.png`. When you change **Runs with**, the markers become paths and the paths become markers. Canopy makes an image larger than 2,000 pixels smaller. **Folder** starts with the folder of the terminal that you came from. The arrow in the field lists the folders of the project, **Choose…** opens the folder picker, and you can also type a path, which completes as the field for the folders of a project does.
2. To add the next step, choose **+** beside a task. Add two tasks after the same one to run them side by side. Under **Start after** you can choose more than one task, so a step can wait for both.
3. Choose **Run tasks**. Every task of the project that has not started runs. Tasks run left to right, up to four at the same time. The clock beside the button starts them at a time that you choose. Canopy must stay open, and keeps the computer awake until the tasks end. The screen can turn off.

A task starts when every task before it is done, and an agent gets their results with its prompt. A task that you add after one that runs joins the run.

You don't need to watch. The footer shows how many tasks run and how many need you, and you can close the window. When every task of a chain is done, the chain moves to **Done** at the end of the page. The heading counts the new results in it. Each result says **New** until you open it. Choose **new results** at the top to open them one after the other.

To clear those tasks, choose **Remove all** beside **Done**, then **Remove all … for good**. This also removes results that you have not opened, and cannot be undone. All other tasks stay.

**When a task needs you**, the tasks after it wait and the others go on. Choose **needs you** at the top to go to it. The panel says what went wrong. Then:

- **Run again** starts it over with a fresh context.
- **Mark as done** accepts the work as it is, and the next tasks start.
- **Edit** changes the prompt first.
- **Open in terminal** continues the agent's own session in a new tab, on macOS.

**Stop** ends one task, and **Stop all** ends every task of the project. Neither takes back changes already made. **Quit** also stops the tasks, and Canopy does not start them again by itself. The tasks that waited are still there when you open Canopy again. See [Recover and troubleshoot](#recover-and-troubleshoot).

On macOS, a command runs in `/bin/sh` with the PATH of your login shell, so it finds the tools that your terminal finds. It does not know the aliases and functions of your shell. On Windows it is one line of `cmd.exe` with a limited environment, so use full paths for tools such as Node.js.

## Run Claude Code and Codex tasks on macOS

A task for **Claude Code** or **Codex** runs the command line tool that you installed, with your account and your settings, in the folder of the task. Install the tool and sign in once in a terminal first. Canopy finds it with the PATH of your login shell.

- Nobody is there to answer a question, so Claude Code works in [auto mode](https://code.claude.com/docs/en/permission-modes). An automatic check allows or blocks each action, including commands and changes outside the folder. The deny rules in your settings still apply. Where auto mode is not available, Claude Code can edit files in its folder, and runs a command only when it is read-only or your settings allow it. Codex works in its workspace sandbox.
- When an agent could not take an action, the task needs you and names what was not allowed. Allow it in your settings, then run the task again.
- Two agents can work in one folder at the same time. They see each other's changes, so give them separate files, or run one after the other. A command has the folder to itself.
- Canopy leaves out an earlier result that looks like it holds a credential, and cuts a long one. The next agent can read the files.

## Optional local Codex prompts and goals

Use this only with a trusted Codex 0.179.0 executable and a trusted local Responses-compatible model server. The server must serve POST /v1/responses on 127.0.0.1 and accept the configured gpt-5 model name without credentials. It can see prompts, workspace context and transferred outputs. Choose a non-sensitive working folder. Codex uses a temporary home, a read-only sandbox and on-request approval. It may read files or run commands allowed by that policy. Canopy does not verify what the local server does with data.

Quit Canopy first. From a fresh PowerShell window, enter your trusted server's port when prompted. These variables apply to this process and its children. Closing the PowerShell window discards its settings. Starting the app again from a clean environment after Quit restores the default behavior.

```powershell
$env:CANOPY_MANAGED_CODEX_EXE = (Get-Command codex.exe -ErrorAction Stop).Source
$env:CANOPY_CODEX_LOCAL_PORT = Read-Host 'Trusted local Responses server port'
& "$env:LOCALAPPDATA\Programs\Canopy\canopy.exe"
```

1. Open **Tasks** and choose **New task**. **Codex** is one of the choices when a local target is configured. The app checks the server version, sandbox and workspace when opening a thread.
2. Use a plain response-only prompt, or start it with `/goal ` followed by an objective such as `/goal Summarize the input contract`. A prompt gets the results of the tasks before it. A goal does not.
3. The panel of a task shows its answer. When Codex asks to run a command, the task needs you. Choose **Decline command** to interrupt that turn. Canopy cannot grant permission. A request can stay open while the window is closed.

A prompt uses an ephemeral thread. A goal needs a model that supports the Codex goal tool. It starts one automatic turn in a fresh thread and writes temporary thread data under %TEMP% in a canopy-codex folder. Canopy verifies removal before recording success. A crash or file lock can leave files behind. Check for residual data after a crash. Do not remove a folder owned by a running process.

The goal must return a final answer and a matching complete status after that turn. A missing or ambiguous result leaves the attempt for review. Check the result and any external effects before starting another run. Goals do not resume prior threads, edit files or run project acceptance checks in this mode.

Run `node acceptance/candidate.mjs <setup> <fresh-output-folder> <sha256> managed` from the source root with CANOPY_CODEX_EXE set to the local Codex executable for a simulated model response.

## Back up, upgrade or remove

Choose **Quit** and wait for `canopy.exe` to exit. Copy the entire `%LOCALAPPDATA%\Canopy` profile to a private backup location, including `workspace.json`, `tasks.sqlite` and any SQLite side files. Protect drafts and recorded task results as sensitive data. Back up project files separately. Raw terminal history and running processes cannot be restored from this copy.

For an upgrade, check the new installer and run it with `install`. For removal, run `& $setup uninstall` from the installer folder using the variable above. Setup changes the program directory at `%LOCALAPPDATA%\Programs\Canopy` and leaves the separate profile in place.

## Recover and troubleshoot

- **Ended panes after restart** — After Quit, Canopy restores the saved layout and starts a fresh shell in each pane. On macOS, each shell starts in the folder that its pane was in. On Windows it does so when the shell reports its folder, as PowerShell can with an OSC 9;9 prompt. If the folder is gone, the shell starts where a new terminal does. If the folder does not let a shell in, the shell starts in the nearest folder around it that does. If a folder above it is closed as well, the shell starts where a new terminal does. A window with no terminal does not come back. When no window has a terminal, Canopy starts one in your home folder. A pane whose project folder is missing returns ended. Restore the folder, then close the pane and open a new terminal. An invalid workspace is set aside in the profile.
- **Folder refused** — Use the full path of a folder that exists on this computer. Symbolic links, directory junctions and parts such as `..` are refused.
- **A task that ran when Canopy stopped** — Canopy cannot know how it ended, so it needs you. Check its files and that its process has ended. Then choose **Run again**. The tasks after it that waited go on when it is done.
- **Tasks that waited when Canopy stopped** — After **Quit**, a crash or a restart of the computer, the tasks that had not started need you, and nothing starts by itself. The top of the page says how many there are and when they can start. Choose **Put back in the queue** to keep their order and the start times that are still to come. When a start time has passed, the button says **Run now**, and the clock beside it sets another time. **Don’t run them** takes them out of the queue, and asks for a second press. The tasks themselves stay. When a chain stopped at a task that ran, start with that task: its chain goes on, and the others still wait for you.
- **Lost edits** — Canopy keeps what you type in a task. After a crash, choose **Continue** beside the unsaved task. **Cancel** removes it. Text that came from a terminal is not kept until you edit it.
- **Save failure** — Preserve unsaved work separately, check free space and profile write access, then retry. **Quit without saving** risks losing changes. To restore a backup, fully quit, preserve the current profile separately and restore a complete matching copy in its place. Reconcile task records with actual files before running anything.
- **Setup refused or interrupted** — Check for a background Canopy process, modified or extra installation files, linked directories or a pending `%LOCALAPPDATA%\Programs\.Canopy-setup` folder. Preserve any retained `previous` directory and error message for inspection. Avoid deleting unfamiliar files or forcing an overwrite.
