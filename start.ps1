$ErrorActionPreference = "Stop"
Write-Host "Starting WhatsApp Auto Message Management System..." -ForegroundColor Green

$backendJob = Start-Process -FilePath "npm.cmd" -ArgumentList "start", "--prefix", "backend" -WorkingDirectory $PSScriptRoot -PassThru
$frontendJob = Start-Process -FilePath "npm.cmd" -ArgumentList "start", "--prefix", "frontend" -WorkingDirectory $PSScriptRoot -PassThru

Write-Host "Backend PID: $($backendJob.Id) -> http://localhost:4000"
Write-Host "Frontend PID: $($frontendJob.Id) -> http://localhost:3000"
Write-Host "Close the spawned windows or press Ctrl+C to stop."
