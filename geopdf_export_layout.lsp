;;; ==========================================================================
;;; Terania GeoPDF Exporter for BricsCAD - LAYOUT / PAPER SPACE version (v1.0)
;;; ==========================================================================
;;; Commands:
;;;   EXPORTGEOPDFLAYOUT - Export the current layout sheet as a georeferenced PDF
;;;   GEOPDFLAYOUT       - Shortcut alias
;;;
;;; What it does:
;;;   1. Run it on a layout tab. The sheet area defaults to the extents of
;;;      everything in paper space (title block, border, viewports), or you
;;;      can pick two corners.
;;;   2. You pick the model space viewport(s) to georeference (Enter = all).
;;;      Each viewport becomes its own georeferenced area in the PDF, so a
;;;      main plan plus a locality inset both work. The largest comes first,
;;;      which is the one the Terania GeoPDF Navigator app uses.
;;;   3. The sheet is plotted with "Print As PDF" on a full-bleed sheet at 1:1
;;;      when it fits the chosen paper (otherwise scaled to fit).
;;;   4. A PowerShell helper adds ISO 32000 geospatial viewports (/VP) to the
;;;      PDF. Readers: Terania GeoPDF Navigator, Avenza Maps, Adobe Acrobat,
;;;      Bluebeam, QGIS / GDAL.
;;;
;;; Viewports must show a plan view (looking straight down) of a drawing in
;;; MGA metres. Twisted viewports are fine. Non-rectangular (clipped)
;;; viewports are georeferenced over their bounding rectangle.
;;;
;;; This file is independent of geopdf_export.lsp (model space version);
;;; both can be loaded at the same time.
;;; ==========================================================================

(vl-load-com)

;;; --------------------------------------------------------------------------
;;; Remembered settings
;;; --------------------------------------------------------------------------
(defun geopdfl:get-setting (key default / v)
  (setq v (getenv (strcat "TeraniaGeoPDF_" key)))
  (if (and v (/= v "")) v default)
)

(defun geopdfl:set-setting (key val)
  (setenv (strcat "TeraniaGeoPDF_" key) val)
)

;;; --------------------------------------------------------------------------
;;; PowerShell helper: written fresh to the temp folder each run
;;; --------------------------------------------------------------------------
(defun geopdfl:write-backend (/ path fp)
  (setq path (strcat (getvar "TEMPPREFIX") "terania_geopdf_layout_backend_v1.ps1"))
  (if (setq fp (open path "w"))
    (progn
      (foreach ln (geopdfl:backend-lines) (write-line ln fp))
      (close fp)
      path
    )
  )
)

;;; Run the helper and wait for it to finish (hidden window).
;;; Returns (exitCode . (list of output lines)).
(defun geopdfl:run-backend (ps1 args / logPath cmd sh rc fp ln lines)
  (setq logPath (strcat (getvar "TEMPPREFIX") "terania_geopdf_layout_backend.log"))
  (if (findfile logPath) (vl-file-delete logPath))
  (setq cmd (strcat "cmd.exe /s /c \"powershell.exe -NoProfile -ExecutionPolicy Bypass -File \""
                    ps1 "\" " args " > \"" logPath "\" 2>&1\""))
  (setq sh (vlax-create-object "WScript.Shell"))
  (setq rc (vl-catch-all-apply 'vlax-invoke-method (list sh 'Run cmd 0 :vlax-true)))
  (if sh (vlax-release-object sh))
  (if (vl-catch-all-error-p rc) (setq rc -1))
  (if (setq fp (open logPath "r"))
    (progn
      (while (setq ln (read-line fp)) (setq lines (cons ln lines)))
      (close fp)
      (vl-file-delete logPath)
    )
  )
  (cons rc (reverse lines))
)

;;; --------------------------------------------------------------------------
;;; Embedded PowerShell helper (geopdf_layout_backend.ps1). Generated from the
;;; .ps1 source; edit that file and regenerate rather than editing these lines.
;;; --------------------------------------------------------------------------
(defun geopdfl:backend-lines ()
  (list
    "# geopdf_layout_backend.ps1 - Terania GeoPDF metadata injector for layouts (v1)"
    "# Called by geopdf_export_layout.lsp. A paper space window was plotted centred"
    "# on a full-bleed sheet; each model space viewport on it is described by"
    "# control points (paper x, paper y, MGA easting, MGA northing). One ISO 32000"
    "# geospatial viewport (/VP entry) is added per drawing viewport, using an"
    "# incremental update so the original PDF bytes are never rewritten."
    "param ("
    "    [string]$InputPdf,"
    "    [string]$OutputPdf,"
    "    [double]$WinMinX,"
    "    [double]$WinMinY,"
    "    [double]$WinMaxX,"
    "    [double]$WinMaxY,"
    "    [double]$PointsPerUnit = 0,"
    "    [int]$Zone = 56,"
    "    [string]$Datum = 'GDA2020',"
    "    # \"px,py,E,N;px,py,E,N;...|px,py,E,N;...\"  one group per viewport"
    "    [string]$Viewports"
    ")"
    "$ErrorActionPreference = 'Stop'"
    "$inv = [System.Globalization.CultureInfo]::InvariantCulture"
    "[System.Threading.Thread]::CurrentThread.CurrentCulture = $inv"
    "$latin1 = [System.Text.Encoding]::GetEncoding(28591)"
    ""
    "function Fail([string]$msg) { [Console]::Error.WriteLine(\"ERROR: $msg\"); exit 1 }"
    "function Num([string]$s) { return [double]::Parse($s, [System.Globalization.NumberStyles]::Float, $inv) }"
    "function F([double]$v, [int]$dp) { return $v.ToString('F' + $dp, $inv) }"
    ""
    "# MGA (Transverse Mercator, GRS80) easting/northing -> latitude/longitude."
    "# Kruger n-series as used by ICSM (sub-millimetre across the zone)."
    "# GDA2020 and GDA94 share the GRS80 ellipsoid, so the same maths serves both;"
    "# the result is in the plan's own datum."
    "function Convert-MGAToLatLon([double]$east, [double]$north, [int]$z) {"
    "    # NB: PowerShell variable names are case-insensitive, so every name here is distinct."
    "    $semiMajor = 6378137.0; $flat = 1.0 / 298.257222101; $k0 = 0.9996"
    "    $n1 = $flat / (2.0 - $flat); $n2 = $n1 * $n1; $n3 = $n2 * $n1; $n4 = $n3 * $n1"
    "    $rectA = $semiMajor / (1.0 + $n1) * (1.0 + $n2 / 4.0 + $n4 / 64.0)"
    "    $b1 = $n1 / 2.0 - 2.0 * $n2 / 3.0 + 37.0 * $n3 / 96.0 - $n4 / 360.0"
    "    $b2 = $n2 / 48.0 + $n3 / 15.0 - 437.0 * $n4 / 1440.0"
    "    $b3 = 17.0 * $n3 / 480.0 - 37.0 * $n4 / 840.0"
    "    $b4 = 4397.0 * $n4 / 161280.0"
    "    $betas = @($b1, $b2, $b3, $b4)"
    "    $xi1 = ($north - 10000000.0) / ($k0 * $rectA)"
    "    $eta1 = ($east - 500000.0) / ($k0 * $rectA)"
    "    $xi = $xi1; $eta = $eta1"
    "    for ($j = 1; $j -le 4; $j++) {"
    "        $xi -= $betas[$j - 1] * [Math]::Sin(2 * $j * $xi1) * [Math]::Cosh(2 * $j * $eta1)"
    "        $eta -= $betas[$j - 1] * [Math]::Cos(2 * $j * $xi1) * [Math]::Sinh(2 * $j * $eta1)"
    "    }"
    "    $chi = [Math]::Asin([Math]::Sin($xi) / [Math]::Cosh($eta))"
    "    $lam = [Math]::Atan2([Math]::Sinh($eta), [Math]::Cos($xi))"
    "    # Conformal latitude -> geodetic latitude"
    "    $e2 = $flat * (2.0 - $flat); $e4 = $e2 * $e2; $e6 = $e4 * $e2; $e8 = $e6 * $e2"
    "    $phi = $chi +"
    "        ($e2 / 2.0 + 5.0 * $e4 / 24.0 + $e6 / 12.0 + 13.0 * $e8 / 360.0) * [Math]::Sin(2 * $chi) +"
    "        (7.0 * $e4 / 48.0 + 29.0 * $e6 / 240.0 + 811.0 * $e8 / 11520.0) * [Math]::Sin(4 * $chi) +"
    "        (7.0 * $e6 / 120.0 + 81.0 * $e8 / 1120.0) * [Math]::Sin(6 * $chi) +"
    "        (4279.0 * $e8 / 161280.0) * [Math]::Sin(8 * $chi)"
    "    $cmDeg = 6.0 * $z - 183.0"
    "    return @{ Lat = $phi * 180.0 / [Math]::PI; Lon = $cmDeg + $lam * 180.0 / [Math]::PI }"
    "}"
    ""
    "# Return the index just past a balanced [ ... ] or << ... >> starting at $start"
    "function Skip-Balanced([string]$s, [int]$start) {"
    "    $depth = 0; $i = $start"
    "    while ($i -lt $s.Length) {"
    "        if ($s[$i] -eq '(') {"
    "            # literal string: skip, honouring escapes and nesting"
    "            $p = 1; $i++"
    "            while ($i -lt $s.Length -and $p -gt 0) {"
    "                if ($s[$i] -eq '\\') { $i += 2; continue }"
    "                if ($s[$i] -eq '(') { $p++ } elseif ($s[$i] -eq ')') { $p-- }"
    "                $i++"
    "            }"
    "            continue"
    "        }"
    "        if ($s[$i] -eq '[') { $depth++ }"
    "        elseif ($s[$i] -eq ']') { $depth--; if ($depth -eq 0) { return $i + 1 } }"
    "        elseif ($i + 1 -lt $s.Length -and $s.Substring($i, 2) -eq '<<') { $depth++; $i += 2; continue }"
    "        elseif ($i + 1 -lt $s.Length -and $s.Substring($i, 2) -eq '>>') { $depth--; $i += 2; if ($depth -eq 0) { return $i }; continue }"
    "        $i++"
    "    }"
    "    return $s.Length"
    "}"
    ""
    "# Remove a top-level key (and its value) from dictionary text"
    "function Remove-Key([string]$dict, [string]$key) {"
    "    $m = [regex]::Match($dict, '/' + $key + '(?![A-Za-z0-9])\\s*')"
    "    if (-not $m.Success) { return $dict }"
    "    $valStart = $m.Index + $m.Length"
    "    if ($valStart -lt $dict.Length -and ($dict[$valStart] -eq '[' -or $dict[$valStart] -eq '<')) {"
    "        $end = Skip-Balanced $dict $valStart"
    "    } else {"
    "        $end = [regex]::Match($dict.Substring($valStart), '^[^/>\\]]*').Length + $valStart"
    "    }"
    "    return $dict.Substring(0, $m.Index) + $dict.Substring($end)"
    "}"
    ""
    "# ---------------------------------------------------------------- inputs"
    "if (-not (Test-Path -LiteralPath $InputPdf)) { Fail \"Plotted PDF not found: $InputPdf\" }"
    "if ($Zone -lt 49 -or $Zone -gt 56) { Fail \"MGA zone must be between 49 and 56 (got $Zone).\" }"
    "$Datum = $Datum.ToUpperInvariant()"
    "if ($Datum -ne 'GDA2020' -and $Datum -ne 'GDA94') { Fail \"Datum must be GDA2020 or GDA94 (got $Datum).\" }"
    "$cadW = $WinMaxX - $WinMinX; $cadH = $WinMaxY - $WinMinY"
    "if ($cadW -le 1e-4 -or $cadH -le 1e-4) { Fail 'The plotted sheet area must have a width and height greater than zero.' }"
    "$vpGroups = @()"
    "foreach ($grp in ($Viewports -split '\\|')) {"
    "    if ($grp.Trim() -eq '') { continue }"
    "    $pts = @()"
    "    foreach ($pt in ($grp -split ';')) {"
    "        if ($pt.Trim() -eq '') { continue }"
    "        $v = $pt -split ','"
    "        if ($v.Count -ne 4) { Fail \"Bad control point: $pt\" }"
    "        $pts += , @((Num $v[0]), (Num $v[1]), (Num $v[2]), (Num $v[3]))"
    "    }"
    "    if ($pts.Count -lt 3) { Fail 'Each viewport needs at least three control points.' }"
    "    $vpGroups += , $pts"
    "}"
    "if ($vpGroups.Count -eq 0) { Fail 'No viewports were given to georeference.' }"
    ""
    "$bytes = [System.IO.File]::ReadAllBytes($InputPdf)"
    "$text = $latin1.GetString($bytes)"
    ""
    "# ---------------------------------------------------------------- locate the page"
    "$pageRx = [regex]'(?s)(?<![0-9])(\\d+)\\s+(\\d+)\\s+obj\\s*(<<(?:(?!endobj).)*?/Type\\s*/Page(?![A-Za-z])(?:(?!endobj).)*>>)\\s*endobj'"
    "$pms = $pageRx.Matches($text)"
    "if ($pms.Count -eq 0) {"
    "    if ($text -match '/ObjStm') { Fail 'The plotted PDF stores its pages in compressed object streams, which this exporter cannot edit. Use the \"Print As PDF.pc3\" device.' }"
    "    Fail 'Could not find the page in the plotted PDF.'"
    "}"
    "# Use the newest copy of the first page object (a PDF may already contain updates)"
    "$objNum = [int]$pms[0].Groups[1].Value"
    "$pm = $pms[0]"
    "foreach ($m in $pms) { if ([int]$m.Groups[1].Value -eq $objNum) { $pm = $m } }"
    "$distinct = @($pms | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)"
    "if ($distinct.Count -gt 1) {"
    "    Write-Output 'WARNING: the plotted PDF has more than one page; only the first page is georeferenced.'"
    "}"
    "$genNum = [int]$pm.Groups[2].Value"
    "$pageDict = $pm.Groups[3].Value"
    ""
    "# MediaBox (on the page, or inherited from the page tree)"
    "$boxRx = '/MediaBox\\s*\\[\\s*([-+0-9.]+)\\s+([-+0-9.]+)\\s+([-+0-9.]+)\\s+([-+0-9.]+)\\s*\\]'"
    "$mb = [regex]::Match($pageDict, $boxRx)"
    "if (-not $mb.Success) { $mb = [regex]::Match($text, $boxRx) }"
    "if (-not $mb.Success) { Fail 'Could not read the page size (MediaBox) from the plotted PDF.' }"
    "$bx0 = Num $mb.Groups[1].Value; $by0 = Num $mb.Groups[2].Value"
    "$bx1 = Num $mb.Groups[3].Value; $by1 = Num $mb.Groups[4].Value"
    "$pgW = [Math]::Abs($bx1 - $bx0); $pgH = [Math]::Abs($by1 - $by0)"
    "$bx0 = [Math]::Min($bx0, $bx1); $by0 = [Math]::Min($by0, $by1)"
    ""
    "$rot = 0"
    "$rm = [regex]::Match($pageDict, '/Rotate\\s+(-?\\d+)')"
    "if ($rm.Success) { $rot = ((([int]$rm.Groups[1].Value) % 360) + 360) % 360 }"
    "if ($rot -eq 90 -or $rot -eq 270) { $dispW = $pgH; $dispH = $pgW } else { $dispW = $pgW; $dispH = $pgH }"
    ""
    "if ((($dispW -ge $dispH) -ne ($cadW -ge $cadH)) -and ([Math]::Abs($dispW / $dispH - 1) -gt 0.05) -and ([Math]::Abs($cadW / $cadH - 1) -gt 0.05)) {"
    "    Write-Output 'WARNING: the PDF page orientation does not match the sheet. Check the GeoPDF lines up before using it.'"
    "}"
    ""
    "# ---------------------------------------------------------------- where the window landed"
    "# The paper space window is plotted centred on a full-bleed sheet, either"
    "# scaled to fit or at a known number of PDF points per paper unit"
    "# (1:1 in millimetres = 72 / 25.4)."
    "if ($PointsPerUnit -gt 0) {"
    "    $s = $PointsPerUnit"
    "} else {"
    "    $s = [Math]::Min($dispW / $cadW, $dispH / $cadH)"
    "}"
    "$plotW = $cadW * $s; $plotH = $cadH * $s"
    "$u0 = ($dispW - $plotW) / 2.0; $v0 = ($dispH - $plotH) / 2.0"
    ""
    "# Displayed-page coordinates (origin bottom-left) -> PDF user space"
    "function To-User([double]$u, [double]$v) {"
    "    switch ($script:rot) {"
    "        90  { return @(($script:bx0 + $script:pgW - $v), ($script:by0 + $u)) }"
    "        180 { return @(($script:bx0 + $script:pgW - $u), ($script:by0 + $script:pgH - $v)) }"
    "        270 { return @(($script:bx0 + $v), ($script:by0 + $script:pgH - $u)) }"
    "        default { return @(($script:bx0 + $u), ($script:by0 + $v)) }"
    "    }"
    "}"
    ""
    "# Paper space point -> PDF user space"
    "function Paper-To-User([double]$px, [double]$py) {"
    "    $u = $script:u0 + ($px - $script:WinMinX) * $script:s"
    "    $v = $script:v0 + ($py - $script:WinMinY) * $script:s"
    "    return (To-User $u $v)"
    "}"
    ""
    "# ---------------------------------------------------------------- coordinate system"
    "$cm = 6 * $Zone - 183"
    "if ($Datum -eq 'GDA2020') {"
    "    $epsg = 7800 + $Zone"
    "    $geog = 'GEOGCS[\"GDA2020\",DATUM[\"Geocentric_Datum_of_Australia_2020\",SPHEROID[\"GRS 1980\",6378137,298.257222101,AUTHORITY[\"EPSG\",\"7019\"]],AUTHORITY[\"EPSG\",\"1168\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"7844\"]]'"
    "} else {"
    "    $epsg = 28300 + $Zone"
    "    $geog = 'GEOGCS[\"GDA94\",DATUM[\"Geocentric_Datum_of_Australia_1994\",SPHEROID[\"GRS 1980\",6378137,298.257222101,AUTHORITY[\"EPSG\",\"7019\"]],TOWGS84[0,0,0,0,0,0,0],AUTHORITY[\"EPSG\",\"6283\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4283\"]]'"
    "}"
    "$name = \"$Datum / MGA zone $Zone\""
    "$wkt = 'PROJCS[\"' + $name + '\",' + $geog + ',PROJECTION[\"Transverse_Mercator\"],PARAMETER[\"latitude_of_origin\",0],PARAMETER[\"central_meridian\",' + $cm + '],PARAMETER[\"scale_factor\",0.9996],PARAMETER[\"false_easting\",500000],PARAMETER[\"false_northing\",10000000],UNIT[\"metre\",1,AUTHORITY[\"EPSG\",\"9001\"]],AXIS[\"Easting\",EAST],AXIS[\"Northing\",NORTH],AUTHORITY[\"EPSG\",\"' + $epsg + '\"]]'"
    ""
    "# One /VP entry per drawing viewport; BBox is the viewport's area on the page"
    "$entries = @()"
    "$k = 0"
    "foreach ($pts in $vpGroups) {"
    "    $k++"
    "    $user = @(); foreach ($p in $pts) { $user += , (Paper-To-User $p[0] $p[1]) }"
    "    $xs = $user | ForEach-Object { $_[0] }; $ys = $user | ForEach-Object { $_[1] }"
    "    $vx0 = ($xs | Measure-Object -Minimum).Minimum; $vx1 = ($xs | Measure-Object -Maximum).Maximum"
    "    $vy0 = ($ys | Measure-Object -Minimum).Minimum; $vy1 = ($ys | Measure-Object -Maximum).Maximum"
    "    $vw = $vx1 - $vx0; $vh = $vy1 - $vy0"
    "    if ($vw -le 0.01 -or $vh -le 0.01) { Fail \"Viewport $k has no size on the page.\" }"
    "    $lpts = @(); $gpts = @()"
    "    for ($i = 0; $i -lt $pts.Count; $i++) {"
    "        $lpts += (F (($user[$i][0] - $vx0) / $vw) 6); $lpts += (F (($user[$i][1] - $vy0) / $vh) 6)"
    "        $ll = Convert-MGAToLatLon $pts[$i][2] $pts[$i][3] $Zone"
    "        $gpts += (F $ll.Lat 9); $gpts += (F $ll.Lon 9)"
    "    }"
    "    $bboxStr = (F $vx0 3) + ' ' + (F $vy0 3) + ' ' + (F $vx1 3) + ' ' + (F $vy1 3)"
    "    $vpName = if ($vpGroups.Count -gt 1) { \"$name (viewport $k)\" } else { $name }"
    "    $entries += \"<< /Type /Viewport /Name ($vpName) /BBox [$bboxStr] /Measure << /Type /Measure /Subtype /GEO\" +"
    "        \" /Bounds [0 0 0 1 1 1 1 0] /GPTS [\" + ($gpts -join ' ') + \"] /LPTS [\" + ($lpts -join ' ') + \"]\" +"
    "        \" /PDU [/M /SQM /DEG] /GCS << /Type /PROJCS /EPSG $epsg /WKT ($wkt) >> >> >>\""
    "}"
    "$vp = \"/VP [ \" + ($entries -join \"`n\") + \" ]\""
    ""
    "# ---------------------------------------------------------------- incremental update"
    "$inner = $pageDict.Substring(2, $pageDict.Length - 4)"
    "$inner = Remove-Key $inner 'VP'"
    "$inner = Remove-Key $inner 'LGIDict'"
    "$newObj = \"$objNum $genNum obj`n<<\" + $inner.TrimEnd() + \"`n$vp`n>>`nendobj`n\""
    ""
    "# Previous cross-reference section and trailer entries"
    "$sx = [regex]::Matches($text, 'startxref\\s+(\\d+)')"
    "if ($sx.Count -eq 0) { Fail 'The plotted PDF has no cross-reference table.' }"
    "$prev = [long]$sx[$sx.Count - 1].Groups[1].Value"
    "$tr = [regex]::Matches($text, '(?s)trailer\\s*(<<.*?>>)\\s*startxref')"
    "if ($tr.Count -gt 0) {"
    "    $trDict = $tr[$tr.Count - 1].Groups[1].Value"
    "} else {"
    "    # Cross-reference stream: take the entries from its dictionary"
    "    $xs2 = [regex]::Match($text.Substring([int]$prev), '(?s)^\\d+\\s+\\d+\\s+obj\\s*(<<.*?>>)\\s*stream')"
    "    if (-not $xs2.Success) { Fail 'Could not read the PDF trailer.' }"
    "    $trDict = $xs2.Groups[1].Value"
    "}"
    "function Get-Entry([string]$key) {"
    "    $m = [regex]::Match($trDict, '/' + $key + '\\s+(\\d+\\s+\\d+\\s+R|\\d+|\\[[^\\]]*\\])')"
    "    if ($m.Success) { return $m.Groups[1].Value } else { return $null }"
    "}"
    "$size = Get-Entry 'Size'; $root = Get-Entry 'Root'; $info = Get-Entry 'Info'; $id = Get-Entry 'ID'"
    "if (-not $root) { Fail 'Could not find the document catalogue (/Root) in the PDF trailer.' }"
    "$size = [Math]::Max([int]$size, $objNum + 1)"
    ""
    "$body = $text"
    "if (-not $body.EndsWith(\"`n\")) { $body += \"`n\" }"
    "$objOffset = $latin1.GetByteCount($body)"
    "$body += $newObj"
    "$xrefOffset = $latin1.GetByteCount($body)"
    "$sb = New-Object System.Text.StringBuilder"
    "[void]$sb.Append(\"xref`n0 1`n0000000000 65535 f `n$objNum 1`n\")"
    "[void]$sb.Append($objOffset.ToString('D10', $inv) + ' ' + $genNum.ToString('D5', $inv) + \" n `n\")"
    "[void]$sb.Append(\"trailer`n<< /Size $size /Root $root\")"
    "if ($info) { [void]$sb.Append(\" /Info $info\") }"
    "if ($id) { [void]$sb.Append(\" /ID $id\") }"
    "[void]$sb.Append(\" /Prev $prev >>`nstartxref`n$xrefOffset`n%%EOF`n\")"
    "$body += $sb.ToString()"
    ""
    "# Write to a temporary file first, then move into place"
    "$outDir = [System.IO.Path]::GetDirectoryName([System.IO.Path]::GetFullPath($OutputPdf))"
    "if (-not (Test-Path -LiteralPath $outDir)) { [void][System.IO.Directory]::CreateDirectory($outDir) }"
    "$tmpOut = $OutputPdf + '.tmp'"
    "[System.IO.File]::WriteAllBytes($tmpOut, $latin1.GetBytes($body))"
    "if (Test-Path -LiteralPath $OutputPdf) { Remove-Item -LiteralPath $OutputPdf -Force }"
    "Move-Item -LiteralPath $tmpOut -Destination $OutputPdf"
    ""
    "$first = $vpGroups[0][$vpGroups[0].Count - 1]"
    "$c = Convert-MGAToLatLon $first[2] $first[3] $Zone"
    "Write-Output (\"OK \" + $name + \" (EPSG:\" + $epsg + \"), \" + $vpGroups.Count + \" viewport(s)  centre \" + (F $c.Lat 6) + \", \" + (F $c.Lon 6))"
    "exit 0"
  )
)

;;; --------------------------------------------------------------------------
;;; Plot device and paper
;;; --------------------------------------------------------------------------
(defun geopdfl:get-pdf-device (layout / devList item)
  (vla-RefreshPlotDeviceInfo layout)
  (setq devList (vlax-safearray->list (vlax-variant-value (vla-GetPlotDeviceNames layout))))
  (setq item (vl-some '(lambda (d) (if (wcmatch (strcase d) "*PRINT AS PDF*") d)) devList))
  (if (not item)
    (setq item (vl-some '(lambda (d) (if (wcmatch (strcase d) "*PDF*") d)) devList))
  )
  (if item item "Print As PDF.pc3")
)

;;; Paper size of a canonical media name, e.g. "ISO_full_bleed_A3_(420.00_x_297.00_MM)"
;;; -> (420.0 297.0), or nil if it can't be read.
(defun geopdfl:media-dims (name / p s lst)
  (if (setq p (vl-string-position (ascii "(") name nil t))
    (progn
      (setq s (vl-string-translate "_" " " (substr name (1+ p))))
      (setq lst (vl-catch-all-apply 'read (list s)))
      (if (and (listp lst) (numberp (car lst)) (numberp (caddr lst)))
        (list (float (car lst)) (float (caddr lst)))
      )
    )
  )
)

;;; Choose the media for the paper size: full-bleed (no margins) and already in
;;; the right orientation, so the plot needs no rotation.
;;; Returns (mediaName needsRotation).
(defun geopdfl:pick-media (layout paper landscape / names best bestScore score dims up orientOk)
  (setq names (vlax-safearray->list (vlax-variant-value (vla-GetCanonicalMediaNames layout))))
  (setq bestScore -1)
  (foreach m names
    (setq up (strcase m))
    (if (wcmatch up (strcat "*[_ ]" paper "[_ (]*"))
      (progn
        (setq dims (geopdfl:media-dims m))
        (setq orientOk (and dims (if landscape (> (car dims) (cadr dims)) (< (car dims) (cadr dims)))))
        (setq score (+ (if orientOk 4 0)
                       (if (wcmatch up "*FULL*BLEED*") 2 0)
                       (if (wcmatch up "ISO*") 1 0)))
        (if (> score bestScore)
          (setq best (list m (not orientOk)) bestScore score)
        )
      )
    )
  )
  best
)

;;; ISO paper sizes in mm (long side, short side)
(defun geopdfl:paper-mm (paper)
  (cdr (assoc paper '(("A0" 1189.0 841.0) ("A1" 841.0 594.0) ("A2" 594.0 420.0)
                      ("A3" 420.0 297.0) ("A4" 297.0 210.0))))
)

;;; --------------------------------------------------------------------------
;;; Plot the window to PDF via ActiveX. Returns T, or an error message string.
;;; The layout's page setup is restored afterwards.
;;; --------------------------------------------------------------------------
(defun geopdfl:plot-activex (minPt maxPt pdfPath paper landscape custom /
                            doc layout plotObj devName media saved props err minSA maxSA oldBg)
  (setq doc (vla-get-ActiveDocument (vlax-get-acad-object)))
  (setq layout (vla-get-ActiveLayout doc))
  (setq plotObj (vla-get-Plot doc))
  (setq props '(ConfigName CanonicalMediaName PlotType UseStandardScale StandardScale
                CenterPlot PlotRotation PaperUnits))
  (setq saved (mapcar '(lambda (p / v)
                         (setq v (vl-catch-all-apply 'vlax-get-property (list layout p)))
                         (if (not (vl-catch-all-error-p v)) (cons p v)))
                      props))
  (setq oldBg (getvar "BACKGROUNDPLOT"))

  (setq err
    (vl-catch-all-apply
      '(lambda ()
         (setq devName (geopdfl:get-pdf-device layout))
         (vla-put-ConfigName layout devName)
         (vla-RefreshPlotDeviceInfo layout)
         (setq media (geopdfl:pick-media layout paper landscape))
         ;; With no match this raises an error, which is reported below
         (vla-put-CanonicalMediaName layout (if media (car media) paper))
         (if (cadr media)
           (princ (strcat "\nNote: no " paper (if landscape " landscape" " portrait")
                          " sheet found; plotting rotated on " (car media) "."))
         )
         (vla-put-PaperUnits layout 1) ; acMillimeters
         (vla-put-PlotRotation layout (if (cadr media) 1 0))
         (setq minSA (vlax-make-safearray vlax-vbDouble '(0 . 1)))
         (vlax-safearray-fill minSA (list (car minPt) (cadr minPt)))
         (setq maxSA (vlax-make-safearray vlax-vbDouble '(0 . 1)))
         (vlax-safearray-fill maxSA (list (car maxPt) (cadr maxPt)))
         (vla-SetWindowToPlot layout minSA maxSA)
         (vla-put-PlotType layout 4) ; acWindow (set after SetWindowToPlot)
         (if custom
           (progn
             (vla-put-UseStandardScale layout :vlax-false)
             (vla-SetCustomScale layout (float (car custom)) (float (cadr custom)))
           )
           (progn
             (vla-put-UseStandardScale layout :vlax-true)
             (vla-put-StandardScale layout 0) ; acScaleToFit
           )
         )
         (vla-put-CenterPlot layout :vlax-true)
         (if oldBg (setvar "BACKGROUNDPLOT" 0))
         (vla-PlotToFile plotObj pdfPath)
       )
    )
  )

  ;; Restore the page setup and settings
  (foreach s saved
    (if s (vl-catch-all-apply 'vlax-put-property (list layout (car s) (cdr s))))
  )
  (if oldBg (setvar "BACKGROUNDPLOT" oldBg))

  (if (vl-catch-all-error-p err)
    (vl-catch-all-error-message err)
    (if (and media (cadr media)) "ROTATED" T)
  )
)

;;; Fallback: command-line -PLOT of the current layout
(defun geopdfl:plot-cmd (minPt maxPt pdfPath paper landscape custom / doc layout devName media mediaName)
  (setq doc (vla-get-ActiveDocument (vlax-get-acad-object)))
  (setq layout (vla-get-ActiveLayout doc))
  (setq devName (geopdfl:get-pdf-device layout))
  (vl-catch-all-apply 'vla-put-ConfigName (list layout devName))
  (setq media (vl-catch-all-apply 'geopdfl:pick-media (list layout paper landscape)))
  (setq mediaName paper)
  (if (and media (not (vl-catch-all-error-p media)))
    (progn
      (setq mediaName (vl-catch-all-apply 'vla-GetLocaleMediaName (list layout (car media))))
      (if (vl-catch-all-error-p mediaName) (setq mediaName (car media)))
    )
  )
  (command "._-PLOT"
           "_Y"                         ; detailed configuration
           (getvar "CTAB")              ; layout
           devName                      ; output device
           mediaName                    ; paper size
           "_M"                         ; millimetres
           (if landscape "_L" "_P")     ; orientation
           "_N"                         ; upside down
           "_W" minPt maxPt             ; window
           (if custom (strcat (rtos (car custom) 2 4) "=" (rtos (cadr custom) 2 4)) "_F")
           "_C"                         ; centre the plot
           "_Y" "."                     ; plot styles
           "_Y"                         ; lineweights
           "_N"                         ; scale lineweights: no
           "_N"                         ; plot paper space last: no
           "_N"                         ; hide paper space objects: no
           "_Y" pdfPath                 ; write to file
           "_N"                         ; don't save changes to layout
           "_Y")                        ; proceed
)

;;; Wait for a file to appear and stop growing (plot writes can lag)
(defun geopdfl:wait-for-file (path maxSecs / waited lastSize size stable)
  (setq waited 0.0 lastSize -1 stable 0)
  (while (and (< waited maxSecs) (< stable 2))
    (if (and (findfile path) (setq size (vl-file-size path)) (> size 0) (= size lastSize))
      (setq stable (1+ stable))
      (setq stable 0)
    )
    (if size (setq lastSize size))
    (command "_.DELAY" 250)
    (setq waited (+ waited 0.25))
  )
  (>= stable 2)
)

;;; --------------------------------------------------------------------------
;;; Layout helpers
;;; --------------------------------------------------------------------------

;;; Bounding box of everything in the current layout's paper space, ignoring
;;; the layout's own overall viewport. Returns ((minx miny) (maxx maxy)) or nil.
(defun geopdfl:paper-extents (/ doc layout blk minP maxP lo hi skip)
  (setq doc (vla-get-ActiveDocument (vlax-get-acad-object)))
  (setq layout (vla-get-ActiveLayout doc))
  (setq blk (vla-get-Block layout))
  (vlax-for ent blk
    (setq skip (and (= (vla-get-ObjectName ent) "AcDbViewport")
                    (= (cdr (assoc 69 (entget (vlax-vla-object->ename ent)))) 1)))
    (if (and (not skip)
             (not (vl-catch-all-error-p (vl-catch-all-apply 'vla-GetBoundingBox (list ent 'minP 'maxP)))))
      (progn
        (setq minP (vlax-safearray->list minP) maxP (vlax-safearray->list maxP))
        (setq lo (if lo (list (min (car lo) (car minP)) (min (cadr lo) (cadr minP))) (list (car minP) (cadr minP))))
        (setq hi (if hi (list (max (car hi) (car maxP)) (max (cadr hi) (cadr maxP))) (list (car maxP) (cadr maxP))))
      )
    )
  )
  (if (and lo hi) (list lo hi))
)

;;; Paper size letters (A0-A4) found in the layout's current media name, or nil
(defun geopdfl:current-paper (/ doc layout media found)
  (setq doc (vla-get-ActiveDocument (vlax-get-acad-object)))
  (setq layout (vla-get-ActiveLayout doc))
  (setq media (vl-catch-all-apply 'vla-get-CanonicalMediaName (list layout)))
  (if (= (type media) 'STR)
    (foreach p '("A0" "A1" "A2" "A3" "A4")
      (if (and (not found) (wcmatch (strcase media) (strcat "*[_ ]" p "[_ (]*,*" p))) (setq found p))
    )
  )
  found
)

;;; Viewports to georeference: the user's selection, or every viewport on the
;;; layout. Excludes the layout's overall viewport. Sorted largest first.
(defun geopdfl:get-viewports (/ ss i ent ed lst)
  (princ "\nSelect the viewport(s) to georeference, or press Enter for all viewports on this layout.")
  (setq ss (ssget (list '(0 . "VIEWPORT") (cons 410 (getvar "CTAB")))))
  (if (not ss)
    (setq ss (ssget "_X" (list '(0 . "VIEWPORT") (cons 410 (getvar "CTAB")))))
  )
  (if ss
    (progn
      (setq i 0)
      (while (< i (sslength ss))
        (setq ent (ssname ss i) ed (entget ent))
        (if (/= (cdr (assoc 69 ed)) 1) (setq lst (cons ent lst)))
        (setq i (1+ i))
      )
    )
  )
  (vl-sort lst '(lambda (a b)
                  (> (* (cdr (assoc 40 (entget a))) (cdr (assoc 41 (entget a))))
                     (* (cdr (assoc 40 (entget b))) (cdr (assoc 41 (entget b)))))))
)

;;; Control points for one viewport: its four corners and centre, each as
;;; (paperX paperY easting northing). Paper -> model uses TRANS through the
;;; viewport itself, so viewport scale, twist and pan are all honoured.
;;; Returns the list, or a string explaining why the viewport was skipped.
(defun geopdfl:viewport-points (ent / ed id cen w h dir vpObj pts res on)
  (setq ed (entget ent))
  (setq id (cdr (assoc 69 ed)) cen (cdr (assoc 10 ed))
        w (cdr (assoc 40 ed)) h (cdr (assoc 41 ed)) dir (cdr (assoc 16 ed)))
  (setq vpObj (vlax-ename->vla-object ent))
  (setq on (vl-catch-all-apply 'vla-get-ViewportOn (list vpObj)))
  (cond
    ((or (null id) (<= id 0) (= on :vlax-false))
     "it is turned off")
    ((not (equal (mapcar '(lambda (v) (/ v (distance '(0 0 0) dir))) dir) '(0.0 0.0 1.0) 1e-6))
     "it is not a plan view")
    (T
     (setq pts (list (list (- (car cen) (/ w 2.0)) (- (cadr cen) (/ h 2.0)))
                     (list (- (car cen) (/ w 2.0)) (+ (cadr cen) (/ h 2.0)))
                     (list (+ (car cen) (/ w 2.0)) (+ (cadr cen) (/ h 2.0)))
                     (list (+ (car cen) (/ w 2.0)) (- (cadr cen) (/ h 2.0)))
                     (list (car cen) (cadr cen))))
     (setq res
       (vl-catch-all-apply
         '(lambda ()
            (command "_.MSPACE")
            (setvar "CVPORT" id)
            (mapcar '(lambda (p / m)
                       (setq m (trans (trans (list (car p) (cadr p) 0.0) 3 2) 2 0))
                       (list (car p) (cadr p) (car m) (cadr m)))
                    pts))))
     (if (/= (getvar "CVPORT") 1) (command "_.PSPACE"))
     (if (vl-catch-all-error-p res)
       (strcat "its coordinates could not be read (" (vl-catch-all-error-message res) ")")
       res)
    )
  )
)

(defun geopdfl:fmt (n) (rtos n 2 4))

;;; --------------------------------------------------------------------------
;;; Main command
;;; --------------------------------------------------------------------------
(defun c:exportgeopdflayout (/ *error* oldEcho ext opt p1 p2 minX minY maxX maxY sheetW sheetH
                               landscape vports groups vpPts reason ent e n ans
                               datum zone paper paperMM custom ppu
                               dwgDir dwgName defaultPath savePath tempPdf altPdf ps1
                               plotRes args result rc lines okLine)

  (defun *error* (msg)
    (if (and (/= (getvar "TILEMODE") 1) (/= (getvar "CVPORT") 1)) (command "_.PSPACE"))
    (if oldEcho (setvar "CMDECHO" oldEcho))
    (redraw)
    (if (and tempPdf (findfile tempPdf)) (vl-file-delete tempPdf))
    (if (and msg (not (wcmatch (strcase msg) "*CANCEL*,*QUIT*,*EXIT*")))
      (princ (strcat "\nGeoPDF layout export error: " msg))
    )
    (princ)
  )

  (setq oldEcho (getvar "CMDECHO"))
  (setvar "CMDECHO" 0)

  (princ "\n=======================================================")
  (princ "\n     Terania GeoPDF Exporter for BricsCAD - Layout       ")
  (princ "\n=======================================================")

  (if (= (getvar "TILEMODE") 1)
    (progn
      (alert "Open the layout tab you want to export, then run EXPORTGEOPDFLAYOUT again.\n\nFor model space, use EXPORTGEOPDF.")
      (exit)
    )
  )
  (if (/= (getvar "CVPORT") 1) (command "_.PSPACE"))

  ;; 1. Sheet area
  (setq ext (geopdfl:paper-extents))
  (initget "Extents Pick")
  (setq opt (getkword "\nSheet area to plot [Extents/Pick corners] <Extents>: "))
  (if (= opt "Pick")
    (progn
      (setq p1 (getpoint "\nFirst corner of the sheet: "))
      (if (not p1) (exit))
      (setq p2 (getcorner p1 "\nOpposite corner: "))
      (if (not p2) (exit))
      (setq ext (list (list (min (car p1) (car p2)) (min (cadr p1) (cadr p2)))
                      (list (max (car p1) (car p2)) (max (cadr p1) (cadr p2)))))
    )
  )
  (if (not ext) (progn (alert "This layout is empty.") (exit)))
  (setq minX (car (car ext)) minY (cadr (car ext)) maxX (car (cadr ext)) maxY (cadr (cadr ext)))
  (setq sheetW (- maxX minX) sheetH (- maxY minY))
  (if (or (< sheetW 1.0) (< sheetH 1.0)) (progn (alert "The sheet area is too small.") (exit)))
  (grdraw (list minX minY) (list maxX minY) 1 1)
  (grdraw (list maxX minY) (list maxX maxY) 1 1)
  (grdraw (list maxX maxY) (list minX maxY) 1 1)
  (grdraw (list minX maxY) (list minX minY) 1 1)
  (princ (strcat "\nSheet area: " (rtos sheetW 2 1) " x " (rtos sheetH 2 1) " (paper units)"))
  (setq landscape (>= sheetW sheetH))

  ;; 2. Viewports and their MGA coordinates
  (setq vports (geopdfl:get-viewports))
  (if (not vports) (progn (alert "No viewports found on this layout.") (exit)))
  (foreach ent vports
    (setq vpPts (geopdfl:viewport-points ent))
    (if (= (type vpPts) 'STR)
      (princ (strcat "\nSkipping a viewport: " vpPts "."))
      (progn
        ;; MGA sanity check on the centre point
        (setq e (nth 2 (last vpPts)) n (nth 3 (last vpPts)))
        (if (and (> e 100000.0) (< e 900000.0) (> n 5000000.0) (< n 9000000.0))
          (setq groups (cons vpPts groups))
          (progn
            (initget "Yes No")
            (setq ans (getkword (strcat "\nA viewport shows E " (rtos e 2 1) ", N " (rtos n 2 1)
                                        ", which doesn't look like MGA. Include it? [Yes/No] <No>: ")))
            (if (= ans "Yes") (setq groups (cons vpPts groups)))
          )
        )
      )
    )
  )
  (setq groups (reverse groups))
  (if (not groups) (progn (alert "None of the selected viewports can be georeferenced.") (exit)))
  (princ (strcat "\nGeoreferencing " (itoa (length groups)) " viewport(s)."))

  ;; 3. Coordinate system
  (initget "GDA2020 GDA94")
  (setq datum (getkword (strcat "\nDatum [GDA2020/GDA94] <" (geopdfl:get-setting "Datum" "GDA2020") ">: ")))
  (if (not datum) (setq datum (geopdfl:get-setting "Datum" "GDA2020")))
  (initget 6)
  (setq zone (getint (strcat "\nMGA zone (49-56) <" (geopdfl:get-setting "Zone" "56") ">: ")))
  (if (not zone) (setq zone (atoi (geopdfl:get-setting "Zone" "56"))))
  (if (or (< zone 49) (> zone 56)) (progn (alert "MGA zone must be between 49 and 56.") (exit)))

  ;; 4. Paper: default to the layout's own paper size. Plot at 1:1 if it fits.
  (setq paper (geopdfl:current-paper))
  (if (not paper) (setq paper (geopdfl:get-setting "LayoutPaper" "A3")))
  (initget "A0 A1 A2 A3 A4")
  (setq ans (getkword (strcat "\nPaper size [A0/A1/A2/A3/A4] <" paper ">: ")))
  (if ans (setq paper ans))
  (setq paperMM (geopdfl:paper-mm paper))
  (if (and (<= (max sheetW sheetH) (+ (car paperMM) 0.5))
           (<= (min sheetW sheetH) (+ (cadr paperMM) 0.5)))
    (setq custom '(1.0 1.0) ppu (/ 72.0 25.4))
    (progn
      (setq custom nil ppu 0.0)
      (princ (strcat "\nThe sheet area is larger than " paper " at 1:1 (paper units taken as mm), so it will be scaled to fit."))
    )
  )

  ;; 5. Output file
  (setq dwgDir (getvar "DWGPREFIX"))
  (if (or (not dwgDir) (= dwgDir "")) (setq dwgDir (getvar "TEMPPREFIX")))
  (setq dwgName (vl-filename-base (getvar "DWGNAME")))
  (if (or (not dwgName) (= dwgName "")) (setq dwgName "GeoPDF_Export"))
  (setq defaultPath (strcat dwgDir dwgName "_" (getvar "CTAB") "_"
                            (if (= datum "GDA94") "MGA94" "MGA2020") "z" (itoa zone) ".pdf"))
  (setq savePath (getfiled "Save GeoPDF As" defaultPath "pdf" 1))
  (if (not savePath) (exit))
  (setq savePath (vl-string-translate "/" "\\" savePath))

  (geopdfl:set-setting "Datum" datum)
  (geopdfl:set-setting "Zone" (itoa zone))
  (geopdfl:set-setting "LayoutPaper" paper)

  ;; 6. Plot the sheet to a temporary PDF
  (setq tempPdf (strcat (getvar "TEMPPREFIX") "terania_geopdf_layout_" (rtos (* (getvar "CDATE") 1e6) 2 0) ".pdf"))
  (if (findfile tempPdf) (vl-file-delete tempPdf))
  (princ "\nPlotting the layout to PDF...")
  (setq plotRes (geopdfl:plot-activex (list minX minY) (list maxX maxY) tempPdf paper landscape custom))
  (if (= (type plotRes) 'STR)
    (if (/= plotRes "ROTATED")
      (progn
        (princ (strcat "\nActiveX plot failed (" plotRes "); trying the -PLOT command..."))
        (geopdfl:plot-cmd (list minX minY) (list maxX maxY) tempPdf paper landscape custom)
      )
    )
  )
  (if (not (geopdfl:wait-for-file tempPdf 30.0))
    (progn
      (setq altPdf (strcat (vl-filename-directory tempPdf) "\\" (vl-filename-base tempPdf) "-" (getvar "CTAB") ".pdf"))
      (if (geopdfl:wait-for-file altPdf 2.0) (setq tempPdf altPdf))
    )
  )
  (if (not (findfile tempPdf))
    (progn (alert "The PDF plot failed or timed out. Check that \"Print As PDF.pc3\" is installed.") (exit))
  )

  ;; 7. Add the georeferencing
  (princ (strcat "\nAdding " datum " / MGA zone " (itoa zone) " georeferencing..."))
  (setq ps1 (geopdfl:write-backend))
  (if (not ps1) (progn (alert "Could not write the helper script to the temp folder.") (exit)))
  (setq args (strcat "-InputPdf \"" (vl-string-translate "/" "\\" tempPdf) "\""
                     " -OutputPdf \"" savePath "\""
                     " -WinMinX " (geopdfl:fmt minX) " -WinMinY " (geopdfl:fmt minY)
                     " -WinMaxX " (geopdfl:fmt maxX) " -WinMaxY " (geopdfl:fmt maxY)
                     " -PointsPerUnit " (rtos ppu 2 9)
                     " -Zone " (itoa zone) " -Datum " datum
                     " -Viewports \""
                     (vl-string-right-trim "|"
                       (apply 'strcat
                         (mapcar '(lambda (g)
                                    (strcat (vl-string-right-trim ";"
                                              (apply 'strcat
                                                (mapcar '(lambda (p)
                                                           (strcat (geopdfl:fmt (nth 0 p)) "," (geopdfl:fmt (nth 1 p)) ","
                                                                   (geopdfl:fmt (nth 2 p)) "," (geopdfl:fmt (nth 3 p)) ";"))
                                                        g)))
                                            "|"))
                                 groups)))
                     "\""))
  (setq result (geopdfl:run-backend ps1 args))
  (setq rc (car result) lines (cdr result))
  (foreach ln lines (princ (strcat "\n  " ln)))
  (setq okLine (vl-some '(lambda (l) (if (wcmatch l "OK *") l)) lines))
  (if (findfile tempPdf) (vl-file-delete tempPdf))
  (setq tempPdf nil)
  (redraw)

  (if (and (= rc 0) okLine (findfile savePath))
    (progn
      (princ "\n=======================================================")
      (princ "\n             GeoPDF layout export complete              ")
      (princ "\n=======================================================")
      (princ (strcat "\nFile:       " savePath))
      (princ (strcat "\nLayout:     " (getvar "CTAB")))
      (princ (strcat "\nCRS:        " datum " / MGA zone " (itoa zone)))
      (princ (strcat "\nSheet:      " (if custom (strcat "1:1 on " paper) (strcat "fit to " paper))))
      (princ (strcat "\nViewports:  " (itoa (length groups)) " georeferenced"))
      (if (= plotRes "ROTATED")
        (princ "\nCheck: the sheet was plotted rotated. Confirm the GeoPDF lines up before field use.")
      )
      (initget "Yes No")
      (setq ans (getkword "\nOpen the GeoPDF now? [Yes/No] <No>: "))
      (if (= ans "Yes") (startapp "explorer.exe" (strcat "\"" savePath "\"")))
    )
    (alert (strcat "Adding the georeferencing failed.\n\n"
                   (if lines (apply 'strcat (mapcar '(lambda (l) (strcat l "\n")) lines))
                       "PowerShell produced no output. Check that PowerShell is available.")))
  )

  (setvar "CMDECHO" oldEcho)
  (princ)
)

;;; Alias
(defun c:geopdflayout () (c:exportgeopdflayout))

(princ "\n=======================================================")
(princ "\n Terania GeoPDF Layout Exporter v1.0 loaded.")
(princ "\n Type EXPORTGEOPDFLAYOUT (or GEOPDFLAYOUT) on a layout tab.")
(princ "\n=======================================================")
(princ)
