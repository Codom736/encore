# A tiny local web server for testing Encore on this PC: http://localhost:8123/
param([int]$Port = 8123, [string]$TestDir = '')
# Optional: -TestDir serves sample songs at /testdata/ for automated testing (never part of the app).
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path.TrimEnd('\') + '\'
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'
  '.webmanifest' = 'application/manifest+json'; '.json' = 'application/json'; '.png' = 'image/png'; '.svg' = 'image/svg+xml'
}
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Serving $root at http://localhost:$Port/"
while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $res = $ctx.Response
  try {
    $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath.TrimStart('/'))
    if ($rel -eq '' -or $rel.EndsWith('/')) { $rel += 'index.html' }
    $base = $root
    if ($TestDir -and $rel -like 'testdata/*') {
      $base = (Resolve-Path $TestDir).Path.TrimEnd('\') + '\'
      $rel = $rel.Substring(9)
      if ($rel -eq 'index.txt') {
        $list = (Get-ChildItem -LiteralPath $base -Recurse -File | ForEach-Object { $_.FullName.Substring($base.Length).Replace('\', '/') }) -join "`n"
        $bytes = [Text.Encoding]::UTF8.GetBytes($list)
        $res.ContentType = 'text/plain; charset=utf-8'
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
        continue
      }
    }
    $full = [IO.Path]::GetFullPath((Join-Path $base $rel))
    if (-not $full.StartsWith($base) -or -not (Test-Path -LiteralPath $full -PathType Leaf) -or $rel -like 'tools/*') {
      $res.StatusCode = 404
    } else {
      $bytes = [IO.File]::ReadAllBytes($full)
      $ext = [IO.Path]::GetExtension($full).ToLower()
      $res.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
      $res.Headers.Add('Cache-Control', 'no-cache')
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
    }
    Write-Host "$($res.StatusCode) /$rel"
  } catch {
    $res.StatusCode = 500
  } finally {
    $res.Close()
  }
}
