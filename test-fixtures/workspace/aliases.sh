# Sample aliases
alias gs='git status --short'
alias logs="tail -n 50 api/app.log"
alias greet='echo hello'
alias build-api='dotnet build api'

mark() {
	echo "$1" > "$2"
}
