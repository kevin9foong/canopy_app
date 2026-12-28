# Prompt marks for Canopy. Each prompt starts with the mark OSC 133 A. The
# output of each command starts with the mark OSC 133 C and ends with the mark
# OSC 133 D, which has the exit code. The marks show nothing. Canopy uses them
# for "Previous prompt" and "Next prompt", to preview the output of the last
# command, and to start a task after a command.
#
# To turn the marks off, put this line in your .zshrc:
#   CANOPY_PROMPT_MARKS=off

# Puts the mark in PS1, so that it comes after the line that zsh adds when
# the last output has no end of line. $1 is 1 when zsh expands % in prompts.
_canopy_marks_add() {
  builtin emulate -L zsh
  builtin local mark=$'%{\e]133;A\a%}'
  if (( ! $1 )); then
    [[ -t 1 ]] && builtin print -n -- '\e]133;A\a'
  elif [[ $PS1 != *"$mark"* ]]; then
    PS1=$mark$PS1
  fi
}

# Runs after the theme's own hooks, so the mark goes on the PS1 that the
# theme made.
_canopy_marks_precmd() {
  builtin local canopy_code=$?
  [[ -t 1 ]] && builtin print -n -- "\e]133;D;$canopy_code\a"
  builtin local canopy_percent=0
  [[ -o prompt_percent ]] && canopy_percent=1
  _canopy_marks_add $canopy_percent
}

# A program that the command starts must not get the mark in PS1.
_canopy_marks_preexec() {
  builtin emulate -L zsh
  builtin local mark=$'%{\e]133;A\a%}'
  PS1=${PS1//"$mark"/}
  [[ -t 1 ]] && builtin print -n -- '\e]133;C\a'
}

# Starts the marks at the first prompt, after .zshrc: a prompt theme can
# replace PS1 and the hook lists while .zshrc runs.
_canopy_marks_begin() {
  builtin local canopy_percent=0
  [[ -o prompt_percent ]] && canopy_percent=1
  builtin emulate -L zsh
  builtin typeset -ga precmd_functions preexec_functions
  precmd_functions=(${precmd_functions:#_canopy_marks_begin})
  builtin unfunction _canopy_marks_begin
  [[ ${CANOPY_PROMPT_MARKS-} == off ]] && builtin return 0
  precmd_functions+=(_canopy_marks_precmd)
  preexec_functions+=(_canopy_marks_preexec)
  _canopy_marks_add $canopy_percent
  # A theme that sets PS1 before each prompt runs after this function for the
  # first prompt only, and drops the mark. Send the mark for that prompt.
  (( canopy_percent )) && [[ -t 1 ]] && builtin print -n -- '\e]133;A\a'
  builtin return 0
}

builtin typeset -ga precmd_functions
precmd_functions+=(_canopy_marks_begin)
