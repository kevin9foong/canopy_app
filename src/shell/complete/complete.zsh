# Writes what Tab would show for $CANOPY_COMPLETE_TEXT to
# $CANOPY_COMPLETE_OUT, and exits. The text goes into the line editor and is
# never run, so it is not in the history either.
#
# The first line is the word that a match replaces. Each other line is a
# match: the text to put in, a tab, and what the completion says about it.
typeset -g _canopy_text=$CANOPY_COMPLETE_TEXT _canopy_out=$CANOPY_COMPLETE_OUT
unset CANOPY_COMPLETE_TEXT CANOPY_COMPLETE_OUT

# Stands in for the builtin that each completion function gives its matches.
_canopy_compadd() {
  # With these options the function only filters its own lists.
  local -a given=("${(@)@[1,(i)(-|--)]}")
  if (( ${given[(I)-[a-zA-Z]#[OAD]]} )); then
    builtin compadd "$@"
    return
  fi
  # A task runs in sh, which has no alias or function of zsh.
  if [[ $compstate[context] == command &&
        $curtag == (aliases|suffix-aliases|global-aliases|functions|parameters) ]]; then
    return 1
  fi
  # This one offers the typed word itself, with its ~ or $ written out.
  (( $funcstack[(I)_expand] )) && return 1
  local -a found shown P p S W d
  zparseopts -E -a found P:=P p:=p S:=S W:=W d:=d
  found=()
  builtin compadd -A found "$@"
  if (( $#d )); then
    # The list has its own names, or it is an array.
    [[ $d[2] == \(* ]] && eval "shown=$d[2]" || shown=("${(@P)d[2]}")
    builtin compadd -D shown "$@"
  fi
  local i word end about
  for (( i = 1; i <= $#found; i++ )); do
    word=$found[i]
    (( ${given[(I)-[a-zA-Z]#Q*]} )) || word=${(q)word}
    word=$IPREFIX$P[2]$p[2]$word
    end=' '
    (( $#S )) && end=$S[2]
    (( ${given[(I)-[a-zA-Z]#f*]} )) && [[ -d ${W[2]:-$p[2]}${(Q)found[i]} ]] && end=/
    about=
    [[ $shown[i] == *' -- '* ]] && about=${shown[i]#* -- }
    print -r -- "${word//[$'\n\t']/}$end"$'\t'"${about//[$'\n\t']/ }" >> $_canopy_out
  done
  builtin compadd "$@"
}

_canopy_matches() {
  print -r -- "$IPREFIX$PREFIX" >> $_canopy_out
  functions[compadd]=$functions[_canopy_compadd]
  _main_complete
  compstate[insert]=
  compstate[list]=
}

# Runs before the first prompt, after every startup file.
_canopy_ask() {
  (( $+functions[_main_complete] )) || { autoload -Uz compinit && compinit -D }
  zle -C _canopy_matches complete-word _canopy_matches
  zle-line-init() { zle _canopy_matches; kill -9 $$ }
  zle -N zle-line-init
  print -z -r -- "$_canopy_text"
}
typeset -ga precmd_functions
precmd_functions+=(_canopy_ask)
