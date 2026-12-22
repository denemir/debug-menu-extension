# Runs one alias or function in Bash from another kind of shell, in that shell's current folder.
# Usage: run-alias.sh <alias file> <name> [arguments...]
command -v shopt > /dev/null && shopt -s expand_aliases
. "$1"
debug_menu_name=$2
shift 2
# Aliases only expand in text parsed after they are defined, hence eval
eval "$debug_menu_name \"\$@\""
