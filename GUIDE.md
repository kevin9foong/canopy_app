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
| Go through the tabs with the keyboard | Ctrl+Shift+S, or ⇧⌘S on macOS, goes to the current tab in the sidebar or in the tab strip. Type the first letters of a name, or of a word in it, to go to that tab. The name of a folder or a project in the sidebar leads to its first tab. For a tab of a name that several have, go on with its folder or its project, as in `codex beacon`. When the folder has no tab, the folder itself gets the keyboard, and the list says that Enter opens a new tab there. The letters show beside the list, a space is one of them, and Backspace takes the last one away. To start a new name, press the key for the list again. When nothing has the letters, the list says so and Enter does nothing. The arrow keys, Home and End also move through the list, and in the sidebar they reach each folder and **New project…** too. Enter opens the tab. Letters work in the menus too. The menu of a tab has **Find a tab by name** as well. Press Shift+F10 on a tab for its menu. Tab goes on to the buttons at the bottom of the window. Escape goes back to the terminal |
| See which tab wants you | A tab shows a circle that turns while work goes on in it, also when the tab is in view: an agent works, or a command has run for a second. A tab that is not in view shows a dot when its work is done: an agent ended its turn, or a command ended. It shows a full bell when an agent waits for your answer, a red warning when an agent stopped with an error, and the outline of a bell when a program only rang the terminal bell. The tooltip of the tab and of the name in the footer says the same in words. An agent that waits keeps its bell until it has the answer. In a split, each pane has its name and its own sign in the margin above its text. A pane that needs attention and does not have the keyboard has a line around it too. The footer names the one that needs attention, also when its tab is scrolled out of view. Select the name to go there, or press Ctrl+Shift+U, or ⇧⌘U on macOS. When several need attention, do it again to go through all of them. An agent that waits for your answer comes first, then one that stopped with an error, then a plain bell. Of each kind, a pane beside the one that you use comes first. When none does, the key goes to an agent that is done, and after those it opens the tasks when one of them needs you or has a new result. When nothing does, the footer says so. A tab that needs attention while Canopy is behind another app is marked also when its pane is in view, and bounces the Dock icon once on macOS or flashes the taskbar button on Windows. On macOS, the Dock icon also shows how many panes need attention. Canopy knows that an agent works, waits or is done when the agent reports its status with OSC 7501, as Claude Code and Codex do. It knows that a command ended when the shell marks its commands with OSC 133 C and its prompts with OSC 133 A. On macOS, zsh does that with no setup. In other shells a command shows no circle and no dot. A program that reads each key itself, such as vim, less, ssh or a Python prompt, shows no circle, and neither does a question for a password. On Windows only an agent shows the circle. |
| Open another window | On macOS press ⌘N. The window starts a shell in the project and folder of the current pane. On Windows, use **Move to new window** in Pane actions |
| Group work by folder | Choose **Projects** in the footer to show the sidebar, then **New project…** at its end. Ctrl+Shift+O, or ⇧⌘O on macOS, does the same from anywhere. The tabs of a project are listed under their folder. The plus of a folder opens a tab in it. A new tab from the keyboard or the plus button is in the same project and folder as the current tab. The pencil beside a project edits or deletes it |
| Split right or down | Ctrl+Shift+D or Ctrl+Shift+E |
| Focus, resize or zoom | Alt+Arrow, drag a divider or press Alt+Shift+Arrow, or press Ctrl+Shift+Z. Alt+Shift+= or a double-click on a divider makes the panes equal |
| Move a pane | Ctrl+Shift+P, then choose a destination or **Move to new window**. With more than four tabs open, choose **Move to tab…** for the list of them. A pane moves between tabs of the same folder, and the menu says so when it leaves out a tab |
| See what you asked an agent | While Claude Code or Codex runs, the arrow at the top of the pane goes to your previous prompt. Press it again for the one before. At the newest output of Claude Code, the arrow also shows the words of the prompt. ⌘↑ on macOS and Ctrl+Shift+Up do the same |
| Go back to the newest output | When you scrolled up, press the arrow in the corner of the pane, or Ctrl+Shift+End, or ⌘End on macOS. The arrow says **New output** when more came since |
| Copy selection or paste | Ctrl+Shift+C or Ctrl+Shift+V. To copy with the pointer, right-click the selected text and choose **Copy**. On Windows, the same menu has **Paste**. Where a program has the mouse, such as tmux, hold Option on macOS or Shift on Windows and drag to select text. A program that does not know bracketed paste, such as cmd, runs each line of a paste at once. There Canopy asks before it pastes several lines. To give an agent a picture when a paste does not, drag its file onto the pane |
| Type the path of a file | Drag the file from another app onto a pane. The path is quoted for the shell, and that pane takes the keyboard |
| Change font size for one pane, or reset it | Ctrl+=, Ctrl+- or Ctrl+0 |
| Set the theme, colours, font, font size and cursor for every terminal | Ctrl+, or the sliders button in the footer opens **Settings**. On macOS press ⌘,. Changes apply at once and stay after a relaunch. **Colours** offers named sets of terminal colours, such as Dracula, Nord, Tokyo Night and Catppuccin, and the tab strip, the sidebar and the footer take their shade from the set. A dark window and a light window each keep their own choice. With a named set, Canopy raises text that is faint on its background to a contrast of 3 to 1, also where a program chooses the colour itself. The font field lists the common monospace fonts that the computer has, and takes the name of any other installed font. |
| Read terminal output with assistive technology | Ctrl+, opens **Settings** (⌘, on macOS). Turn on **Screen reader mode**, then press Escape. Only the active pane exposes rows and announces new output. Turn it off the same way. The setting stays for later launches. |
| Switch to a light background | Ctrl+, opens **Settings** (⌘, on macOS). Choose the **Light** theme, or **Match system** to follow the computer. It applies to every window and stays after a relaunch. |

In a build with shortcut settings, open **Keyboard shortcuts** with Ctrl+Shift+/ or the question mark in the terminal footer. Type there to find a shortcut by its name, or by a common word for it, such as `maximize`. **Canopy Guide** at the end of the list opens this guide in your browser. The key also opens the list over Preview, where it starts with the shortcuts for Preview. Choose a letter for New tab, Pane actions, Split right, Split down or Zoom or restore. The modifier stays Ctrl+Shift. A letter already in use is unavailable. To swap two bindings, move one to a spare letter first. Changes apply across windows in the same profile. **Reset shortcuts** restores all five defaults. Press Escape to return to the terminal.

In pasted text, each control character other than a tab or an end of line becomes a space. A program that tells pasted text from typed text, as zsh does, then waits for your Enter. A program that does not runs each pasted line at once.

If a clipboard read stalls, open Find with Ctrl+Shift+F and press Esc to return to the terminal. Leaving the terminal cancels pending clipboard reads. Text already accepted for input stays queued.

Use Ctrl+Shift+F, or **Find…** in the pane menu, for a literal search in the current terminal. Find opens with the word that you searched for last. The search ignores case until you type a capital letter: `error` also finds `Error`, and `Error` finds only `Error`. When only a capital letter hides the matches, Find tells you to try small letters. In a program that fills the screen, such as Claude Code and Codex with their usual display, Find sees only what is on the screen, and says so: use the search of the program for the rest. It starts at the newest match, the one nearest to the live output. Enter goes to the previous, older match, Shift+Enter goes to the next, newer one, and Esc closes search. On macOS, ⇧⌘G and ⌘G do the same, also after Find closed: they open it and go on with the last word. While search is open, Canopy highlights visible matches and selects the current one. The copy key takes that match, or the text you selected in the search field. A new pane size or font size keeps the current match, and the count follows new output. Search stays open while you use another app and closes when you click the terminal or another pane. When you reconnect to a running shell, Canopy restores up to 1,000 physical rows of scrollback within a 256 KiB limit. Wrapped lines can return as separate rows. Narrower panes can clip old lines. If a pattern of rows repeats after a history clear or reset, some newer rows may be hidden. Quit discards terminal history. Clearing scrollback hides prior rows from the restored view but does not securely erase the underlying memory.

The same key, or **Find**, finds a word in the document that Preview shows. On Windows, Ctrl+F does this too. A diagram with the word in it is one match and gets a frame. In a diagram on its own, each label with the word is a match, and the view moves to it. A document is read down, so the search starts at the first match from the place in view, Enter goes to the next match and Shift+Enter to the previous one. Esc closes the search and leaves the document at the match. A second Esc closes Preview.

Use Ctrl+Shift+R, or ⇧⌘R on macOS, to preview terminal text as a document. **Preview output or reply** in the pane menu does the same. The preview shows the selection. When nothing is selected, it shows all that the last command printed, also the part that scrolled off the screen. While Claude Code or Codex runs in the pane, it shows the agent's last reply as the agent wrote it, with each code block and diagram whole, and the title says **Last reply**. The agent draws a reply on the terminal without its Markdown, so Canopy reads the reply from the session file that the agent keeps on this computer. It reads only the sessions of the folder that the pane is in, and it shows a reply only when that reply is the last thing that the agent said on the screen. After the agent says or does more, Preview shows the screen and says so. When the last reply is still in the output above, **Show last reply** opens it. It does so too when Canopy needs more than a second to find the reply, and a note says when it cannot read the reply. Of an output longer than 5,000 lines it shows the last 5,000, and a note above them says that the start is cut. When you scrolled back above that output, while a command runs, and in a shell that does not mark its commands (zsh on macOS marks them), it shows the visible screen without the prompt line that holds the cursor. It lays out Markdown headings, lists, tables and task lists. Columns that a program printed keep their places. In a file and in the last reply, it also shows the HTML that people write in Markdown for GitHub, such as images, keys and the parts of `<details>`, and the alerts such as `[!WARNING]`. Every other tag shows as text, and so do all tags in what a program printed. No script or style in a document runs. The dialog gets wider for a table or a diagram that needs it. A table that is still wider than the dialog scrolls to the side, and it fades out where it goes on. The names of the columns stay in view, and so does the first column of a table that scrolls sideways. YAML front matter at the start of a document shows as a code block. Mermaid text is drawn as a diagram, with or without its code fence, and you can copy its source. Each code block and each table has a Copy button. A table is pasted as a table, or as its Markdown where only text fits. **Copy Markdown** copies the whole text without the screen's indent, and so does ⌘C on macOS or Ctrl+C on Windows while no text is selected. The arrow beside it opens a menu. **Copy for Slack** and **Copy for Notion** copy the document so that it keeps its formatting when you paste it into that app. Slack has no headings or tables, so a heading is pasted as bold text and a table as columns in a code block. Web links open in your browser. `<br>` starts a new line everywhere, as in the cell of a table. In a document with four headings or more, **Contents**, or the key C, lists them, and a heading in the list takes you to it. Esc closes the preview. The same document opens again at the place where you left it.

When Claude Code or Codex writes a Mermaid diagram in a reply, Canopy draws it in the terminal, over the rows of its text. Hold Ctrl, or ⌘ on macOS, and click the drawing to enlarge it in Preview, or choose **Enlarge**. **Source** shows the text again, and **Diagram** brings the drawing back. A drawing that would be too small to read stays as text, with **Enlarge** and **Diagram** over it. A right-click on a drawing opens the pane menu, with **Enlarge diagram** as its first item. A selection and Find show the text too. A flowchart that runs down is drawn from left to right in the terminal when that makes it larger. Preview opens the same drawing, larger than it is in the terminal, and **Copy source** gives the text that the agent wrote. Canopy reads the diagram from the session file of the agent, so it is whole also where the agent cuts a long line with `…`. A Mermaid text that no agent wrote, such as one in an editor, stays as text. When there is no room beside the drawing, **Enlarge** shows only while the pointer is over it.

To open a file that the output names, hold Ctrl, or ⌘ on macOS, and click its path. Or right-click the path: **Open in Preview** and **Copy path** are at the top of the menu. A web address has **Open link** and **Copy link** there. Preview shows Markdown files (`.md`, `.markdown`) as documents, Mermaid files (`.mmd`, `.mermaid`) as diagrams and images (`.png`, `.jpg`, `.gif`, `.webp`, `.svg`, `.bmp`, `.avif`) with a **Copy image** button. A Markdown document, and Markdown text from the terminal, also shows the images that it names from this computer, up to 24 of them. An image path that is not whole starts at the folder of the document. Canopy does not load an image from a web address: the document shows its name. When an image or a linked file cannot be shown, Preview names the file and says why. A link in the document to another file that Preview shows opens that file, and so does a path in the words of the document, in code or not, such as `docs/plan.md`. A link to a heading goes to that heading. **Back**, or ⌘[ on macOS and Alt+← on Windows, returns to the place that you came from. In a file that a link opened, Esc goes back to the document with the link. A relative path starts at the folder of the pane. A program can also link its text to a file with OSC 8, and the same click opens that file. When the program reads the mouse, as Codex does, a plain click on its link to an image opens the image in Preview, because the panel of Codex cannot draw a PNG in Canopy and shows an SVG as its source. On macOS, hold ⌘ and click a marker such as `[Image #1]` to see the image that you pasted into Claude Code, before or after you send the message. You can also ⌘-click a marker in a Codex prompt to preview an image pasted in that pane. Codex reuses numbers across prompts, so each number opens its most recent paste while Codex is running. On Windows, Claude Code can link the `[Image #1]` below a sent message when its links are on: put `"env": { "FORCE_HYPERLINK": "1" }` in `~/.claude/settings.json`. The commands that Claude Code runs get this variable too. Preview does not open other file types, and says so when you click the path of one in the same way, or in a document that it shows. There, **Copy path** copies it. It does not open documents larger than 2 MB or images larger than 32 MB.

An image file or a single diagram fills the window. A diagram whose words would then be too small to read opens at its actual size, from its start. In a document, click a diagram or an image to enlarge it, also in the result of a task. **Enlarge** above a diagram does the same. An image inside a link opens the link instead. Zoom with **−** and **+**, the keys of the same names, a pinch, or Ctrl or ⌘ with the scroll wheel. The percentage goes between the size that fits and the actual size, as a double-click does. The keys are 0 to fit and 1 for the actual size. Drag or scroll to move around. The arrow beside **Copy source** copies a diagram as an image, for an app such as Slack, or as SVG. Esc closes an enlarged picture and returns to the document.

A program can also draw a picture in the pane. Canopy shows sixel images and the inline images of iTerm2 (PNG, JPEG and GIF, with no animation), which tools such as `imgcat` and `chafa -f sixel` print. On a display with two device pixels for each point, such as a Retina display, an inline image uses the device pixels, so a file with enough pixels shows sharp. A pane keeps 128 MB of pictures and lets the oldest go. The pictures of a session do not come back after Canopy restarts. On Windows, the console of Windows 10 and Windows Server 2022 passes an inline image to Canopy and drops a sixel image, so a sixel image does not show there.

Press Ctrl+Shift+Up or Ctrl+Shift+Down, or ⌘↑ and ⌘↓ on macOS, to jump to the previous or next prompt. **Previous prompt** and **Next prompt** in the pane menu do the same. In Claude Code and Codex they go to the prompts that you sent, when the agent uses its inline display: `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1 claude`, or `codex --no-alt-screen`. In a shell, they work when the shell marks its prompts with OSC 133 A. On macOS, zsh marks each prompt with no setup: Canopy starts zsh with one startup file of its own, and zsh then reads your files as usual. To turn these marks off, put `CANOPY_PROMPT_MARKS=off` in your `.zshrc`. Other shells mark their prompts when your profile sends the mark. Down after the last mark returns to live output. Canopy keeps up to 1,000 marks in the current view and drops them on reset or remount. When there is no other prompt, the footer says so. A program that fills the screen has its earlier prompts itself. In Codex with its usual display, Canopy goes to the previous prompt with the wheel and a click, as you can with the pointer. For the next one, scroll down, or press F3 to find words, which is fn+F3 on most Mac keyboards. When Claude Code fills the screen, press Ctrl+O, then `{` or `}` for the previous or next prompt, or `/` to search. Canopy says so when you press the key. Ctrl+Shift+Up and Ctrl+Shift+Down still go to any other program that fills the screen. Canopy does not change your shell profile.

A project has a name and a list of folders. When you leave the name empty, the project takes the name of its first folder. A full path in the name of a project with no folder becomes its folder. In the dialog, **Choose folders…** opens Finder on macOS, or Explorer on Windows, and adds the folders that you choose to the list. You can also type a full path and press Enter, or paste several paths, one on each line. The field completes a path as `cd` does in a terminal, on macOS and Windows: matching folders show while you type, and Tab completes the name. When more than one folder matches, Tab types what they have in common, then chooses the first. The arrow keys choose another, Enter takes it, and Escape closes the list. A path can start with `~`, your home folder. On Windows, both `\` and `/` work, and network paths such as `\\server\share` are not completed. The cross beside a folder takes it off the list.

Escape closes the dialog and keeps what you typed for the next time. **Cancel** discards it.

To change a project, choose the pencil beside its name in the sidebar. A project that has no folder yet shows **Add a folder…** there. A terminal stays in the project while the project lists its folder. When you remove the folder, the terminal moves to **No project** and keeps running. You can rename a project while one of its folders is missing. Task cards keep the project name that they were saved with.

To move a tab into a project, drag its row in the sidebar onto the project, or onto one of its folders. You can also choose **Move to “Project”** in the menu of the tab, which works in the tab strip and from the keyboard. With more than three places to go to, the menu has **Move to project…** for the list of them. On the project, the tab gets the folder that its shell is in, or else the first one. If the project has no folders yet, the folder that the shell is in becomes its first. Drag it onto **No project**, or choose **Move out of its project**, to take it out. Press Escape to cancel. The shells keep running and stay in their current folder. After you quit and open Canopy again, a terminal in a project starts inside its project folder.

To make the sidebar wider or narrower, drag the line at its edge. The panel of a task on the **Tasks** page has the same line. From the keyboard, press Tab until the line is marked, then use the arrow keys. Canopy keeps each width after a relaunch, and a double-click on the line brings the first width back.

With no tab open, the sidebar still lists your projects. Choose a folder there to start in it, or press the sidebar key to hide the list. **Settings** and **Keyboard shortcuts** are in the footer there too, and their keys work.

To put the tabs of a folder in another order, drag a row up or down in the sidebar. A line shows where the tab goes.

To delete a project, choose the pencil, then **Delete project…**. Its terminals keep running and move to **No project**. The folders and their files stay on your computer.

**Close the window** to leave shells and queued work running. Launch Canopy again to reconnect. **Close pane** ends that shell. On macOS, a shell that waits at its prompt closes at once. A shell that runs a program asks first, because its output is lost: **Close pane** or **Close tab** there stops the shell and its processes. On Windows, Canopy asks each time. On macOS, a shell that exits closes its pane: type `exit` or press Ctrl+D at an empty prompt. A session that had ended before the window opened stays, and shows **Session ended**. A pane that shows **Connection lost** gets no more output from its shell, and what you type does not reach it. The shell can still be running: select **Reconnect** to draw it again. On Windows, the pane of a shell that exits stays with its output until you choose **Close pane** in it. **Quit** ends all sessions across windows. On Windows, Ctrl+Shift+Q focuses Quit and Enter activates it. On macOS, choose **Quit Canopy** in the menu bar or press ⌘Q. While a shell runs a program, or the queue runs a task, Canopy asks first: Enter quits, and Esc keeps Canopy open. When every shell waits at its prompt, Canopy quits at once, and the next launch opens the same tabs in the same folders. If Canopy cannot save the tabs, it stays open and says so, and **Quit without saving** ends it. Finish or stop active work first.

On Windows, Canopy cannot tell whether a shell waits at its prompt. **Quit** asks there while any shell is open or the queue runs a task, in any window.

## Use Canopy on macOS

**Settings → Power → Keep Mac awake** is on by default. It prevents idle sleep across all windows while tasks wait for their start time, run or hand off to the next task. Terminal programs also count, including background jobs. An empty shell prompt or an agent reporting that it is idle does not count. Turn the switch off to let macOS use its usual sleep settings.

The display can sleep. To keep working with the lid closed, [connect power, an external display, a keyboard and a mouse](https://support.apple.com/en-us/102501). Closing an undocked MacBook can pause work.

To install the app, see [Install](README.md#install). Canopy starts your login shell, so your prompt, your aliases and your `PATH` are the ones you have in other terminals. With two or more tabs, a tab strip shows at the top of the window, as in a browser: drag a tab to move it, and select the plus button for a new tab. Right-click a tab, or press Shift+F10 on it, for its menu: **Close tab**, **Close other tabs** and **Close tabs to the right**. A row of the sidebar does what a tab does: right-click it for the same menu, where **Close tabs below** closes the tabs under it, double-click it to name the tab, and middle-click it or select its cross to close the tab. Canopy asks one time before it ends shells that run a program. To get a closed tab back, press ⇧⌘T or choose **Reopen closed tab** in the menu, as in a browser. ⌥⌘W closes the whole tab with every pane in it, and ⇧⌘W closes the window. The tab returns to its place with the same split, the keyboard is in the pane that had it, and each pane starts a new shell in the folder that its old shell was in. The old shells and their output do not come back. Canopy remembers the last ten closed tabs of a window until the window closes. A tab whose shell exited, as after `exit` or one Ctrl+D too many, is one of them. Its new shell starts in the folder that the old shell reported last, or else in the one where it started. A tab shows the title that its program reports. To give a tab a name of your own, double-click the tab, or choose **Rename tab…** in its menu or in the pane menu. The name stays until you rename the tab with an empty name, and it is there after a relaunch. When the program reports none, the tab shows the name of the folder that the shell is in, and `~` for your home folder. When two tabs have the same name, each one also shows the folder that differs, such as `claude · atlas` and `claude · beacon`.

The menu bar has the main actions, most of them with their key: **Settings…** in the Canopy menu, **New Tab**, **New Window**, **New Project…**, **Split Right**, **Split Down**, **Reopen Closed Tab** and **Close Tab** in **File**, **Tasks**, **Find a Tab by Name**, **Preview Output or Reply**, **Previous Prompt** and **Next Prompt** in **View**, and **Keyboard Shortcuts** in **Help**. An item does what its key does. When no window is open, it brings the windows back first. **Canopy Guide** in **Help** opens this page.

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
| Next agent or task that waits or is done | ⇧⌘U |
| Move tab back | ⌃⇧Page Up |
| Move tab forward | ⌃⇧Page Down |
| Rename tab | Double-click |
| Go to tab 1 to 8 | ⌘1 – ⌘8 |
| Last tab | ⌘9 |
| New project | ⇧⌘O |
| Show or hide projects | ⌘B |
| Find a tab by name | ⇧⌘S |
| Settings | ⌘, |
| Keyboard shortcuts | ⌘/ |
| New task on the page of tasks | N |
| Save task | ⌘↩ |
| Save and add next | ⇧⌘↩ |
| Go from task to task | Arrow keys |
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
| Preview output or reply | ⇧⌘R |
| Back in Preview | ⌘[ |
| Previous prompt | ⌘↑ |
| Next prompt | ⌘↓ |
| Copy selection | ⌘C |
| Paste | ⌘V |
| Select all | ⌘A |
| Select while a program has the mouse | ⌥ and drag |
| Clear scrollback | ⌘K |
| Scroll to top | ⌘Home |
| Scroll to bottom | ⌘End |
| Increase font size | ⌘= |
| Decrease font size | ⌘- |
| Reset font size | ⌘0 |
| Start or end of line | ⌘← / ⌘→ |
| Delete to start of line | ⌘⌫ |
| Open a link or a file | ⌘-click |
| Copy all of a document or a picture | ⌘C |
| Zoom a picture in Preview | + / − |
| Fit a picture, or show its actual size | 0 / 1 |
| Contents of a document | C |
<!-- /mac-keys -->

A key with a punctuation mark is the key that prints that mark on your keyboard, on any layout. Where a mark needs Option, such as `]` on a German keyboard, use ⌥⌘ and an arrow key to move between panes. Most of the Ctrl+Shift keys in [Work in a terminal](#work-in-a-terminal) work on macOS too. ⌘W closes the dialog or the agent usage panel that is open, if there is one. Keys that a shell needs, such as Ctrl+C, Ctrl+D and Option+Arrow, go to the shell. ⌥← and ⌥→ move by word. ⌥⌫ deletes the word before the cursor, and ⌥⌦ the word after it. ⇧↩ adds a line to the message that you write in Claude Code or Codex. In a shell it runs the command, as ↩ does.

## See how much agent usage is left

The terminal footer shows what is left of each agent's usage limit, for example **Codex 91% left**. Each bar beside the name is one limit window. The number is the window that will run out first, and it turns amber at 25% and red at 10%. Select the meter to see each window and when it starts again. Escape closes that panel, and so does the key that closes a pane. The footer has no meter when no agent has reported a limit on this computer.

| Agent | Where the numbers come from |
| --- | --- |
| Codex | The newest session log in the Codex folder. Codex writes its limits there after each reply. |
| Claude Code, on macOS | Claude Code gives its limits only to a status line command. Select the meter, then **Show Claude usage**. Canopy adds a `statusLine` entry to the Claude Code settings file. The command saves the limits in the Canopy profile folder and shows nothing in Claude Code. The first numbers arrive with the next reply in Claude Code. **Stop reading Claude usage** removes the entry. |

Canopy does not offer **Show Claude usage** when Claude Code already has a status line, and it never replaces one. Claude Code reports limits only for a subscription plan.

A model with a limit of its own, such as Claude Fable, has its own bar, and its own name and rows in the panel. The agent names these models, so the rows change when the limits of your plan do. The number in the footer does not count them, because the agent still works with another model.

Canopy reads no credentials and sends no request for these numbers. To get the limits of single models, on macOS, it starts your own Claude Code or Codex in the background, at most once in five minutes each and only after that agent did new work. The agent then asks its server. No model runs, and this uses none of your limit. For Claude Code, this needs **Show Claude usage** to be on. The other numbers are as old as the last reply of the agent, and the panel shows that age. A window whose reset time has passed shows as 100% left.

## Run tasks

A task is one agent, or one command, with one job. Press Ctrl+Shift+B, or ⇧⌘B on macOS, or choose **Tasks** in the footer. The same keys close the page. It shows the work of one project: its tasks and its open terminals, as steps of the same kind. Each task starts with a fresh context.

**Treat every prompt and command as code that runs with your account's permissions.** Read text that you paste before you run it.

1. Choose **New task**, or press N. Say what the agent should do, choose what runs it and in which folder. The name comes from the first line, and changes with it until you type a name of your own. Ctrl+Shift+N in a terminal, or ⇧⌘N on macOS, starts a task from the selected text.

   On macOS, the prompt completes as the tool that runs it does. For Claude Code, type `/` at the start for a skill or command. For Codex, type `$` for a skill. For both, type `@` for a file. For a command, press Tab: Canopy asks your own zsh, with your startup files, and does not run the text. Another login shell has no completion here. Choose with the arrow keys and Enter or Tab, or press Escape to close the list.

   On macOS, paste an image into the prompt to send it to Claude Code or Codex with the text. A marker such as `[Image #1]` shows where you pasted it, so you can write "make [Image #1] look like [Image #2]". You can move a marker like other text. The image shows under the prompt with its number, and removing it there also removes its marker. When you delete only the marker, the agent still gets the image. In a command, which can also take images on Windows, a pasted image is the path of its file, for example `sips -g pixelWidth /path/to/image.png`. When you change **Runs with**, the markers become paths and the paths become markers. Canopy makes an image larger than 2,000 pixels smaller. **Folder** starts with the folder of the terminal that you came from. The arrow in the field lists the folders of the project, **Choose…** opens the folder picker, and you can also type a path, which completes as the field for the folders of a project does.

   On macOS, **Model** and **Effort** set what Claude Code or Codex uses for this task. Canopy asks the agent for its list, so you see the models of your version and account. **Default** leaves the choice to the settings of the agent, and a new task starts with it. A model of Codex comes with its own effort, which you can change. In Claude Code, an effort that the new model does not have goes back to **Default**. **Continue in terminal** goes on with the model and effort of that run.
2. To add the next step while you write, choose **Save and add next**, or press Ctrl+Shift+Enter, or ⇧⌘↩ on macOS. A new form opens for the task after this one, with the same agent and folder. After a command it starts with the last agent before that command. Save the last step with **Save task**, or press Ctrl+Enter, or ⌘↩ on macOS. To add a step later, choose **+** after the last task of a chain, or on macOS after a terminal. To put a task between two others, choose the **+** on the line that joins them. The later task then waits for the new one. This also works when the later task is done: it then says **Edited since it ran**, and must run again. It does not work while the later task runs. To run a task side by side with the next one, select the task before them and choose **Add a task beside the next one**, or point at it and choose the branch at its corner. Under **Start after** you can choose more than one task, so a step can wait for both. To change the order, select a task that has not started and choose **Move earlier** or **Move later**. It changes places with the task before or after it. **Undo** at the bottom of the page takes that back.
3. Choose **Run tasks**. Every task of the project that has not started runs. Tasks run left to right, up to four at the same time. The arrow keys go from task to task, and Tab goes to the buttons beside the task. The clock beside the button starts them at a time that you choose. **Starts at** at the top then has that time: press it to choose another one, to run the tasks now, or to call the run off. The clock offers that time for tasks that you add later. To change only one chain, select its first task: **Change time** gives the chain another time, and **Don’t run** takes its tasks out of the run. Keep Canopy open. By default, Canopy keeps the computer awake until the tasks end. The screen can turn off. To run only one chain, select its first task and choose **Run chain**.

**To run chains one after the other**, choose **One chain at a time** beside the button. It shows when you have two chains or more, and one of them still has to start or go on. The chains of the project then take turns, so agents of two chains do not change one folder at the same time. A chain that runs already, or waits to run, goes first. Each chain shows its number. Choose another number to give a chain that turn, until it starts. A task that waits for its turn says the number of the chain before it. A chain that stops at a task that needs you gives its turn to the next chain, so one failure does not end the night. After you settle that task, its chain goes on when the chain that runs now ends. You can make or change the choice while chains run. The tasks that run go on to their end, and only what still waits gets another turn. The choice holds for a start time too, and Canopy remembers it. A new chain has no number until you give it the same time, and then joins the others. A task that you start from its own panel does not wait for a turn, unless it needed you before. The next chain waits for that task.

A task starts when every task before it is done, and an agent gets their results with its prompt. Each task that you choose under **Start after** has **Use result** beside it. Clear it when the new task must only wait for that one. So a task can wait for two others and use the result of one. A command never gets a result. A task that you add after one that runs joins the run.

The result of an agent is its last message. When an agent after it uses that result, Canopy asks for a short message with the outcome, the files changed, decisions and open problems. To ask for something else, such as a list of the failing tests, write it in **What should the next task know?**. The form does not ask when only commands, or tasks that do not use the result, come after it. This holds for what is in the chain when the task starts, so add the next task before that.

**An agent is done when it ends its turn, and a command is done when it ends.** This is the same for a task and for a terminal that you opened yourself.

- On macOS, a task for Claude Code or Codex works in a tab of its own, which opens behind the tab in use. To steer the agent, choose the task and then **Show terminal**, and type there. The task shows what the agent does, and its result is the last reply. When you go on in that terminal, the task takes the newer reply. A task after it that has already started keeps the reply that it got. Under **Prompt**, that task says which reply it used and when that reply came. Open the line to read the exact words. When the task before it has given another reply since, the line also says **Newer reply at** and the time. The task stays done. Run the task again to give it the newest reply. If the agent before it still works, the task waits.
- A task after a terminal waits for the work that is in it now. When nothing is, it waits for the next work. If an agent there already ended its turn, or the step of a command says that it is done, the task starts at once with that result. When the terminal or its agent closes first, the step needs you. You can remove a step that waits for the next work, and the terminal stays.
- **Run tasks**, **Stop all** and the turns of the chains leave the terminals that you opened alone.

Rest the pointer on a card to read its whole name. When the tasks of a project use more than one folder, each card names its folder.

You don't need to watch. The footer counts the tasks that need you, the new results and the tasks that run, in every project. Choose it to open the task that needs you, or else the first new result. You can close the window. Tasks keep their place while the page is open. Each time that you open the page or choose a project, what needs you is at the top, and each chain that is all done is under **Done** at the end. The heading counts the new results in it. Each result says **New** until you open it. Choose **new results** at the top to open them one after the other.

To clear those tasks, choose **Remove all** beside **Done**, then **Remove all … for good**. This also removes results that you have not opened, and cannot be undone. All other tasks stay.

When a task starts to need you while Canopy is behind another app, the Dock icon bounces once on macOS, or the taskbar button flashes on Windows.

To take out a task that has not run, select it and choose **Remove**. **Remove chain** takes out its whole chain. **Undo** at the bottom of the page brings them back, and so does ⌘Z on macOS or Ctrl+Z on Windows. Undo again to bring back what you removed before that. The offer ends when you run tasks or quit Canopy. A task that ran, or that waits in a run, takes a second press and does not come back.

**When a task needs you**, the tasks after it wait and the others go on. Choose **needs you** at the top, or press Ctrl+Shift+U (⇧⌘U on macOS), to go to it. Press the key again for the next one. The panel takes the keyboard: Tab goes to its buttons, and Escape goes back to what opened it. It says what went wrong. Then:

- **Run again** starts it over with a fresh context. When several tasks failed, for example at a usage limit, **Run … again** at the top starts them all over. The clock beside each of these starts them at a time that you choose. After a usage limit, the button beside it says when the limit ends, for example **At 3:00 AM**, and runs them then.
- **Mark as done** accepts the work as it is, and the next tasks start. After a run that failed, it asks for a second press when another task waits for this one.
- **Show terminal** goes to the agent, for example to answer its question or to correct it. When that tab is closed, **Continue in terminal** goes on with the same conversation in a new tab. The agent still knows what it did. When it ends its turn, the task takes that reply as its result. Both are for macOS.
- **Edit** changes the prompt first. **Save and run** then starts it over with the new prompt. When a folder has moved, choose the new one in one task. Canopy then offers it for the other tasks that use the old one.
- For a terminal you opened yourself, Tasks shows the latest prompt and reply it can read from Claude Code or Codex. For shells that mark commands, it shows the command line and output. Canopy reads up to 2,000 recent rows. If a program clears the screen or hides part of a conversation, choose **Show terminal** to check it.
- **Remove** on a standalone terminal closes its tab and ends the session. In a split, only that pane closes. Canopy asks first if a program is running or it cannot tell. Closing the terminal discards its output.
- **Remove** takes the task off the page. It first says which tasks can then start without it, and a second press removes it. A terminal that Canopy opened for the task closes too, unless something runs in it. If you added a task after a terminal, removing that saved step leaves its terminal open.

You can also edit a task that runs. That run does not get the change. **Save for next run** lets it go on. When it ends, the task needs you if other tasks wait for it: choose **Run again**, or **Mark as done** to keep the result that it has. **Stop and run**, pressed twice, stops the agent and starts it over with the new prompt. What it did in the folder stays.

When you change a done task, it says **Edited since it ran** and must run again. **Save and run** runs it at once. The done tasks after it stay done, because a change can matter to one of them and not to another. Each says under **Prompt** which result it used. **Run from here** runs the task and all the tasks after it again.

**Stop** ends one task, and **Stop all** ends every task of the project. **Stop** asks for a second press when the task ran for more than two minutes, because a new run starts from the beginning. **Stop all** always asks, and says how many run and how many are up next. When nothing runs yet, the button is **Don’t run any**. Escape takes back the first press, as it does for **Remove**. A task says **Stopping…** until it has ended. Neither takes back changes already made. An agent ends with every command that it started, and so it does when you close its tab. After that, **Continue in terminal** goes on with its session. In a terminal that you opened yourself, **Stop** only presses Escape or Ctrl+C, and the terminal stays. A task that you stopped needs you while other tasks wait for it: choose **Run again**, or **Mark as done** when its work is good. **Quit** also stops the tasks, and Canopy does not start them again by itself. The tasks that waited are still there when you open Canopy again. See [Recover and troubleshoot](#recover-and-troubleshoot).

On macOS, a command runs in `/bin/sh` with the PATH of your login shell, so it finds the tools that your terminal finds. It does not know the aliases and functions of your shell. It works in a tab of its own, which opens behind the tab in use, so you can watch it and answer it. On Windows it is one line of `cmd.exe` with a limited environment, so use full paths for tools such as Node.js.

On macOS, the tab of a command goes like this:

- **It is done:** the tab closes, and the output stays with the task. When you look at the tab at that moment, it stays until you close it, run the task again or remove the task.
- **It fails:** the tab stays, with your shell in the folder of the task. What you type there does not change the task. Choose **Run again** or **Mark as done** when you fixed it. **Run again** opens a new tab and closes the old one.
- **It asks something:** the task needs you when the command reads each key itself. Choose **Show terminal** and answer there. A question that waits for Enter looks like work that goes on. A command that nobody answers ends after an hour.
- **It prints its output as it does for a person:** some tools use columns or shorten long lines in a terminal. Canopy keeps the text without colors, and only the end of a very long one. Git and other tools do not open a pager.
- **No terminal is free, or no window is open:** the command runs in the background, with a row in the sidebar.

## Run Claude Code and Codex tasks on macOS

A task for **Claude Code** or **Codex** runs the command line tool that you installed, with your account and your settings, in the folder of the task. Install the tool and sign in once in a terminal first. Canopy finds it with the PATH of your login shell.

- To ask you less, Claude Code works in [auto mode](https://code.claude.com/docs/en/permission-modes). An automatic check allows or blocks each action, including commands and changes outside the folder. The deny rules in your settings still apply. Where auto mode is not available, Claude Code can edit files in its folder, and asks before it runs a command that your settings do not allow. Codex uses the sandbox and approvals of your settings.
- When an agent asks a question, the task needs you. Choose **Show terminal** and answer there. In a folder that is new to the tool, the first question is whether you trust it.
- An agent task has no time limit, and its tab stays open when it is done. It closes when you remove the task. Canopy has room for 32 terminals. **Run again** opens a new tab, and closes the old one when its agent is at rest.
- Two agents can work in one folder at the same time. They see each other's changes, so give them separate files, or run one after the other. A command has the folder to itself.
- Canopy leaves out an earlier result that looks like it holds a credential, and cuts the middle out of a long one: over 12 KB from an agent, or 4 KB from a command. The next agent can read the files.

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

Run `node acceptance/candidate.ts <setup> <fresh-output-folder> <sha256> managed` from the source root with CANOPY_CODEX_EXE set to the local Codex executable for a simulated model response.

## Back up, upgrade or remove

Choose **Quit** and wait for `canopy.exe` to exit. Copy the entire `%LOCALAPPDATA%\Canopy` profile to a private backup location, including `workspace.json`, `tasks.sqlite` and any SQLite side files. Protect drafts and recorded task results as sensitive data. Back up project files separately. Raw terminal history and running processes cannot be restored from this copy.

For an upgrade, check the new installer and run it with `install`. For removal, run `& $setup uninstall` from the installer folder using the variable above. Setup changes the program directory at `%LOCALAPPDATA%\Programs\Canopy` and leaves the separate profile in place.

## Recover and troubleshoot

- **Ended panes after restart** — After Quit, Canopy restores the saved layout. On macOS, an open tab for a completed, unchanged Claude Code or Codex task resumes the saved conversation when the session and folder are available. The task stays done until you send another message. Other panes start fresh shells. On macOS, each shell starts in the folder that its pane was in. On Windows it does so when the shell reports its folder, as PowerShell can with an OSC 9;9 prompt. If the folder is gone, the shell starts where a new terminal does. If the folder does not let a shell in, the shell starts in the nearest folder around it that does. If a folder above it is closed as well, the shell starts where a new terminal does. A window with no terminal does not come back. When no window has a terminal, Canopy starts one in your home folder. A pane whose project folder is missing returns ended. Restore the folder, then close the pane and open a new terminal. An invalid workspace is set aside in the profile.
- **Folder refused** — Use the full path of a folder that exists on this computer. Symbolic links, directory junctions and parts such as `..` are refused.
- **A task that ran when Canopy stopped** — Canopy cannot know how it ended, so it needs you. Check its files and that its process has ended. Then choose **Mark as done** or **Run again**. The tasks after it that waited go on when it is done.
- **Tasks that waited when Canopy stopped** — After **Quit**, a crash or a restart of the computer, the tasks that had not started need you, and nothing starts by itself. The top of the page says how many there are and when they can start. Choose **Put back in the queue** to keep their order and the start times that are still to come. When a start time has passed, the button says **Run now**, and the clock beside it sets another time. **Don’t run them** takes them out of the queue, and asks for a second press. The tasks themselves stay. When a chain stopped at a task that ran, start with that task: its chain goes on, and the others still wait for you.
- **Lost edits** — Canopy keeps what you type in a task. After a crash, choose **Edit draft** beside the recovered task draft. **Cancel**, then **Discard**, removes it. Text that came from a terminal is not kept until you edit it.
- **Save failure** — Preserve unsaved work separately, check free space and profile write access, then retry. **Quit without saving** risks losing changes. To restore a backup, fully quit, preserve the current profile separately and restore a complete matching copy in its place. Reconcile task records with actual files before running anything.
- **Setup refused or interrupted** — Check for a background Canopy process, modified or extra installation files, linked directories or a pending `%LOCALAPPDATA%\Programs\.Canopy-setup` folder. Preserve any retained `previous` directory and error message for inspection. Avoid deleting unfamiliar files or forcing an overwrite.
