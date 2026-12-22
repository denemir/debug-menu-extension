# Recreates the local database
param([string]$Out)
Set-Content -LiteralPath $Out -Value "reset"
