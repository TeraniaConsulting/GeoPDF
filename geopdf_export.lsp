;;; ==========================================================================
;;; Terania GeoPDF Exporter for BricsCAD  (v2.0)
;;; ==========================================================================
;;; Commands:
;;;   EXPORTGEOPDF  - Export a window of the drawing as a georeferenced PDF
;;;   GEOPDF        - Shortcut alias
;;;   MGA2020PDF    - Shortcut alias
;;;
;;; What it does:
;;;   1. You pick two corners of the area to export (drawing in MGA metres).
;;;   2. You choose the datum (GDA2020 / GDA94), MGA zone (49-56), paper size
;;;      and scale (Fit, or a true scale such as 1:500).
;;;   3. The window is plotted with "Print As PDF" on a full-bleed sheet in
;;;      the matching orientation, so its position on the page is known exactly.
;;;   4. A PowerShell helper adds an ISO 32000 geospatial viewport (/VP) to the
;;;      PDF as an incremental update. Readers: Terania GeoPDF Navigator,
;;;      Avenza Maps, Adobe Acrobat, Bluebeam, QGIS / GDAL.
;;;
;;; Your last choices (datum, zone, paper, scale) are remembered.
;;; The helper script is written to the Windows temp folder on every run, so
;;; only this one .lsp file needs to be loaded.
;;; ==========================================================================

(vl-load-com)

;;; --------------------------------------------------------------------------
;;; Remembered settings
;;; --------------------------------------------------------------------------
(defun geopdf:get-setting (key default / v)
  (setq v (getenv (strcat "TeraniaGeoPDF_" key)))
  (if (and v (/= v "")) v default)
)

(defun geopdf:set-setting (key val)
  (setenv (strcat "TeraniaGeoPDF_" key) val)
)

;;; --------------------------------------------------------------------------
;;; PowerShell helper: written fresh to the temp folder each run
;;; --------------------------------------------------------------------------
(defun geopdf:write-backend (/ path fp)
  (setq path (strcat (getvar "TEMPPREFIX") "terania_geopdf_backend_v2.ps1"))
  (if (setq fp (open path "w"))
    (progn
      (foreach ln (geopdf:backend-lines) (write-line ln fp))
      (close fp)
      path
    )
  )
)

;;; Run the helper and wait for it to finish (hidden window).
;;; Returns (exitCode . (list of output lines)).
(defun geopdf:run-backend (ps1 args / logPath cmd sh rc fp ln lines)
  (setq logPath (strcat (getvar "TEMPPREFIX") "terania_geopdf_backend.log"))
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
;;; Embedded PowerShell helper (geopdf_backend.ps1). Generated from the .ps1
;;; source; edit that file and regenerate rather than editing these lines.
;;; --------------------------------------------------------------------------
(defun geopdf:backend-lines ()
  (list
    "# geopdf_backend.ps1 - Terania GeoPDF metadata injector (v2)"
    "# Called by geopdf_export.lsp. Adds an ISO 32000 geospatial viewport (/VP)"
    "# to a PDF plotted from BricsCAD, using an incremental update so the"
    "# original PDF bytes are never rewritten."
    "param ("
    "    [string]$InputPdf,"
    "    [string]$OutputPdf,"
    "    [double]$MinX,"
    "    [double]$MinY,"
    "    [double]$MaxX,"
    "    [double]$MaxY,"
    "    [int]$Zone = 56,"
    "    [string]$Datum = 'GDA2020',"
    "    [double]$PlotScale = 0"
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
    "$cadW = $MaxX - $MinX; $cadH = $MaxY - $MinY"
    "if ($cadW -le 1e-4 -or $cadH -le 1e-4) { Fail 'Export box must have a width and height greater than zero.' }"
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
    "    Write-Output 'WARNING: the PDF page orientation does not match the export box. Check the GeoPDF lines up before using it.'"
    "}"
    ""
    "# ---------------------------------------------------------------- where the window landed"
    "# The window is plotted centred on a full-bleed sheet, either scaled to fit"
    "# or at a fixed 1:PlotScale (drawing units in metres, paper in mm)."
    "if ($PlotScale -gt 0) {"
    "    $s = (1000.0 / $PlotScale) * 72.0 / 25.4     # PDF points per metre"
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
    "# Control points: the four corners plus the centre of the export box"
    "$cad = @("
    "    @($MinX, $MinY), @($MinX, $MaxY), @($MaxX, $MaxY), @($MaxX, $MinY),"
    "    @((($MinX + $MaxX) / 2.0), (($MinY + $MaxY) / 2.0))"
    ")"
    "$user = @(); foreach ($c in $cad) {"
    "    $u = $u0 + ($c[0] - $MinX) * $s; $v = $v0 + ($c[1] - $MinY) * $s"
    "    $user += , (To-User $u $v)"
    "}"
    "$xs = $user | ForEach-Object { $_[0] }; $ys = $user | ForEach-Object { $_[1] }"
    "$vx0 = ($xs | Measure-Object -Minimum).Minimum; $vx1 = ($xs | Measure-Object -Maximum).Maximum"
    "$vy0 = ($ys | Measure-Object -Minimum).Minimum; $vy1 = ($ys | Measure-Object -Maximum).Maximum"
    "$vw = $vx1 - $vx0; $vh = $vy1 - $vy0"
    ""
    "$lpts = @(); $gpts = @()"
    "for ($i = 0; $i -lt $cad.Count; $i++) {"
    "    $lpts += (F (($user[$i][0] - $vx0) / $vw) 6); $lpts += (F (($user[$i][1] - $vy0) / $vh) 6)"
    "    $ll = Convert-MGAToLatLon $cad[$i][0] $cad[$i][1] $Zone"
    "    $gpts += (F $ll.Lat 9); $gpts += (F $ll.Lon 9)"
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
    "$bboxStr = (F $vx0 3) + ' ' + (F $vy0 3) + ' ' + (F $vx1 3) + ' ' + (F $vy1 3)"
    "$vp = \"/VP [ << /Type /Viewport /Name ($name) /BBox [$bboxStr] /Measure << /Type /Measure /Subtype /GEO\" +"
    "      \" /Bounds [0 0 0 1 1 1 1 0] /GPTS [\" + ($gpts -join ' ') + \"] /LPTS [\" + ($lpts -join ' ') + \"]\" +"
    "      \" /PDU [/M /SQM /DEG] /GCS << /Type /PROJCS /EPSG $epsg /WKT ($wkt) >> >> >> ]\""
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
    "$c = Convert-MGAToLatLon (($MinX + $MaxX) / 2.0) (($MinY + $MaxY) / 2.0) $Zone"
    "Write-Output (\"OK \" + $name + \" (EPSG:\" + $epsg + \")  centre \" + (F $c.Lat 6) + \", \" + (F $c.Lon 6))"
    "exit 0"
  )
)

;;; --------------------------------------------------------------------------
;;; Plot device and paper
;;; --------------------------------------------------------------------------
(defun geopdf:get-pdf-device (layout / devList item)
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
(defun geopdf:media-dims (name / p s lst)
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
(defun geopdf:pick-media (layout paper landscape / names best bestScore score dims up orientOk)
  (setq names (vlax-safearray->list (vlax-variant-value (vla-GetCanonicalMediaNames layout))))
  (setq bestScore -1)
  (foreach m names
    (setq up (strcase m))
    (if (wcmatch up (strcat "*[_ ]" paper "[_ (]*"))
      (progn
        (setq dims (geopdf:media-dims m))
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
(defun geopdf:paper-mm (paper)
  (cdr (assoc paper '(("A0" 1189.0 841.0) ("A1" 841.0 594.0) ("A2" 594.0 420.0)
                      ("A3" 420.0 297.0) ("A4" 297.0 210.0))))
)

;;; --------------------------------------------------------------------------
;;; Plot the window to PDF via ActiveX. Returns T, or an error message string.
;;; The layout's page setup is restored afterwards.
;;; --------------------------------------------------------------------------
(defun geopdf:plot-activex (minPt maxPt pdfPath paper landscape scale /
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
         (setq devName (geopdf:get-pdf-device layout))
         (vla-put-ConfigName layout devName)
         (vla-RefreshPlotDeviceInfo layout)
         (setq media (geopdf:pick-media layout paper landscape))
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
         (if (> scale 0)
           (progn
             (vla-put-UseStandardScale layout :vlax-false)
             (vla-SetCustomScale layout 1000.0 (float scale)) ; 1000 mm = scale metres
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

;;; Fallback: command-line -PLOT (model space only)
(defun geopdf:plot-cmd (minPt maxPt pdfPath paper landscape scale / doc layout devName media mediaName)
  (setq doc (vla-get-ActiveDocument (vlax-get-acad-object)))
  (setq layout (vla-get-ActiveLayout doc))
  (setq devName (geopdf:get-pdf-device layout))
  (vl-catch-all-apply 'vla-put-ConfigName (list layout devName))
  (setq media (vl-catch-all-apply 'geopdf:pick-media (list layout paper landscape)))
  (setq mediaName paper)
  (if (and media (not (vl-catch-all-error-p media)))
    (progn
      (setq mediaName (vl-catch-all-apply 'vla-GetLocaleMediaName (list layout (car media))))
      (if (vl-catch-all-error-p mediaName) (setq mediaName (car media)))
    )
  )
  (command "._-PLOT"
           "_Y"                         ; detailed configuration
           "Model"                      ; layout
           devName                      ; output device
           mediaName                    ; paper size
           "_M"                         ; millimetres
           (if landscape "_L" "_P")     ; orientation
           "_N"                         ; upside down
           "_W" minPt maxPt             ; window
           (if (> scale 0) (strcat "1000=" (itoa scale)) "_F")
           "_C"                         ; centre the plot
           "_Y" "."                     ; plot styles
           "_Y"                         ; lineweights
           "_A"                         ; shade plot as displayed
           "_Y" pdfPath                 ; write to file
           "_N"                         ; don't save changes to layout
           "_Y")                        ; proceed
)

;;; Wait for a file to appear and stop growing (plot writes can lag)
(defun geopdf:wait-for-file (path maxSecs / waited lastSize size stable)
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
;;; Main command
;;; --------------------------------------------------------------------------
(defun c:exportgeopdf (/ *error* oldEcho pt1 pt2 w1 w2 minX maxX minY maxY boxW boxH
                         landscape datum zone paper scale paperMM plotW plotH
                         dwgDir dwgName defaultPath savePath tempPdf altPdf ps1
                         plotRes args result rc lines okLine ans)

  (defun *error* (msg)
    (if oldEcho (setvar "CMDECHO" oldEcho))
    (redraw)
    (if (and tempPdf (findfile tempPdf)) (vl-file-delete tempPdf))
    (if (and msg (not (wcmatch (strcase msg) "*CANCEL*,*QUIT*,*EXIT*")))
      (princ (strcat "\nGeoPDF export error: " msg))
    )
    (princ)
  )

  (setq oldEcho (getvar "CMDECHO"))
  (setvar "CMDECHO" 0)

  (princ "\n=======================================================")
  (princ "\n          Terania GeoPDF Exporter for BricsCAD          ")
  (princ "\n=======================================================")

  ;; The drawing must be in model space, in plan view of the World UCS, so that
  ;; picked points and the plotted window are true MGA coordinates.
  (if (= (getvar "TILEMODE") 0)
    (progn (setvar "TILEMODE" 1) (princ "\nSwitched to the Model tab."))
  )
  (if (or (/= (getvar "WORLDUCS") 1)
          (/= (getvar "VIEWTWIST") 0.0)
          (not (equal (getvar "VIEWDIR") '(0.0 0.0 1.0) 1e-9)))
    (progn
      (command "_.UCS" "_W")
      (command "_.PLAN" "_W")
      (princ "\nSet the UCS to World and the view to plan so coordinates are true MGA.")
    )
  )

  ;; 1. Export window
  (setq pt1 (getpoint "\nFirst corner of the area to export: "))
  (if (not pt1) (exit))
  (setq pt2 (getcorner pt1 "\nOpposite corner: "))
  (if (not pt2) (exit))
  (setq w1 (trans pt1 1 0) w2 (trans pt2 1 0))
  (setq minX (min (car w1) (car w2)) maxX (max (car w1) (car w2))
        minY (min (cadr w1) (cadr w2)) maxY (max (cadr w1) (cadr w2)))
  (setq boxW (- maxX minX) boxH (- maxY minY))
  (if (or (< boxW 0.01) (< boxH 0.01))
    (progn (alert "The export area has no width or height.") (exit))
  )
  (grdraw (list minX minY) (list maxX minY) 1 1)
  (grdraw (list maxX minY) (list maxX maxY) 1 1)
  (grdraw (list maxX maxY) (list minX maxY) 1 1)
  (grdraw (list minX maxY) (list minX minY) 1 1)

  ;; Sanity check: MGA eastings are 100 000-900 000 m, Australian northings 5-9 million m
  (if (not (and (> minX 100000.0) (< maxX 900000.0) (> minY 5000000.0) (< maxY 9000000.0)))
    (progn
      (initget "Yes No")
      (setq ans (getkword (strcat "\nThese coordinates don't look like MGA (E " (rtos minX 2 1)
                                  ", N " (rtos minY 2 1) "). Export anyway? [Yes/No] <No>: ")))
      (if (/= ans "Yes") (exit))
    )
  )
  (if (not (member (getvar "INSUNITS") '(0 6)))
    (princ "\nWarning: drawing units are not set to metres (INSUNITS). The exporter assumes 1 unit = 1 metre.")
  )

  (princ (strcat "\nArea: " (rtos boxW 2 2) " m (E-W) x " (rtos boxH 2 2) " m (N-S)"))
  (setq landscape (>= boxW boxH))

  ;; 2. Coordinate system
  (initget "GDA2020 GDA94")
  (setq datum (getkword (strcat "\nDatum [GDA2020/GDA94] <" (geopdf:get-setting "Datum" "GDA2020") ">: ")))
  (if (not datum) (setq datum (geopdf:get-setting "Datum" "GDA2020")))
  (initget 6)
  (setq zone (getint (strcat "\nMGA zone (49-56) <" (geopdf:get-setting "Zone" "56") ">: ")))
  (if (not zone) (setq zone (atoi (geopdf:get-setting "Zone" "56"))))
  (if (or (< zone 49) (> zone 56))
    (progn (alert "MGA zone must be between 49 and 56.") (exit))
  )

  ;; 3. Paper and scale
  (initget "A0 A1 A2 A3 A4")
  (setq paper (getkword (strcat "\nPaper size [A0/A1/A2/A3/A4] <" (geopdf:get-setting "Paper" "A3") ">: ")))
  (if (not paper) (setq paper (geopdf:get-setting "Paper" "A3")))
  (setq paperMM (geopdf:paper-mm paper))
  (initget 6 "Fit")
  (setq scale (getint (strcat "\nScale 1:<number> or [Fit] <" (geopdf:get-setting "Scale" "Fit") ">: ")))
  (if (not scale)
    (setq scale (if (= (geopdf:get-setting "Scale" "Fit") "Fit") "Fit" (atoi (geopdf:get-setting "Scale" "Fit"))))
  )
  (if (= scale "Fit") (setq scale 0))
  (if (> scale 0)
    (progn
      (setq plotW (/ (* boxW 1000.0) scale) plotH (/ (* boxH 1000.0) scale))
      (if (or (> (max plotW plotH) (car paperMM)) (> (min plotW plotH) (cadr paperMM)))
        (progn
          (alert (strcat "At 1:" (itoa scale) " the area is " (rtos plotW 2 0) " x " (rtos plotH 2 0)
                         " mm, which does not fit on " paper ".\nThe plan will be scaled to fit instead."))
          (setq scale 0)
        )
      )
    )
  )

  ;; 4. Output file
  (setq dwgDir (getvar "DWGPREFIX"))
  (if (or (not dwgDir) (= dwgDir "")) (setq dwgDir (getvar "TEMPPREFIX")))
  (setq dwgName (vl-filename-base (getvar "DWGNAME")))
  (if (or (not dwgName) (= dwgName "")) (setq dwgName "GeoPDF_Export"))
  (setq defaultPath (strcat dwgDir dwgName "_" (if (= datum "GDA94") "MGA94" "MGA2020") "z" (itoa zone) ".pdf"))
  (setq savePath (getfiled "Save GeoPDF As" defaultPath "pdf" 1))
  (if (not savePath) (exit))
  (setq savePath (vl-string-translate "/" "\\" savePath))

  (geopdf:set-setting "Datum" datum)
  (geopdf:set-setting "Zone" (itoa zone))
  (geopdf:set-setting "Paper" paper)
  (geopdf:set-setting "Scale" (if (> scale 0) (itoa scale) "Fit"))

  ;; 5. Plot the window to a temporary PDF
  (setq tempPdf (strcat (getvar "TEMPPREFIX") "terania_geopdf_plot_" (rtos (* (getvar "CDATE") 1e6) 2 0) ".pdf"))
  (if (findfile tempPdf) (vl-file-delete tempPdf))
  (princ "\nPlotting to PDF...")
  (setq plotRes (geopdf:plot-activex (list minX minY) (list maxX maxY) tempPdf paper landscape scale))
  (if (= (type plotRes) 'STR)
    (if (/= plotRes "ROTATED")
      (progn
        (princ (strcat "\nActiveX plot failed (" plotRes "); trying the -PLOT command..."))
        (geopdf:plot-cmd (list minX minY) (list maxX maxY) tempPdf paper landscape scale)
      )
    )
  )
  (if (not (geopdf:wait-for-file tempPdf 30.0))
    (progn
      (setq altPdf (strcat (vl-filename-directory tempPdf) "\\" (vl-filename-base tempPdf) "-Model.pdf"))
      (if (geopdf:wait-for-file altPdf 2.0) (setq tempPdf altPdf))
    )
  )
  (if (not (findfile tempPdf))
    (progn (alert "The PDF plot failed or timed out. Check that \"Print As PDF.pc3\" is installed.") (exit))
  )

  ;; 6. Add the georeferencing
  (princ (strcat "\nAdding " datum " / MGA zone " (itoa zone) " georeferencing..."))
  (setq ps1 (geopdf:write-backend))
  (if (not ps1) (progn (alert "Could not write the helper script to the temp folder.") (exit)))
  (setq args (strcat "-InputPdf \"" (vl-string-translate "/" "\\" tempPdf) "\""
                     " -OutputPdf \"" savePath "\""
                     " -MinX " (rtos minX 2 4) " -MinY " (rtos minY 2 4)
                     " -MaxX " (rtos maxX 2 4) " -MaxY " (rtos maxY 2 4)
                     " -Zone " (itoa zone) " -Datum " datum
                     " -PlotScale " (itoa scale)))
  (setq result (geopdf:run-backend ps1 args))
  (setq rc (car result) lines (cdr result))
  (foreach ln lines (princ (strcat "\n  " ln)))
  (setq okLine (vl-some '(lambda (l) (if (wcmatch l "OK *") l)) lines))
  (if (findfile tempPdf) (vl-file-delete tempPdf))
  (setq tempPdf nil)
  (redraw)

  (if (and (= rc 0) okLine (findfile savePath))
    (progn
      (princ "\n=======================================================")
      (princ "\n                 GeoPDF export complete                 ")
      (princ "\n=======================================================")
      (princ (strcat "\nFile:   " savePath))
      (princ (strcat "\nCRS:    " datum " / MGA zone " (itoa zone)))
      (princ (strcat "\nScale:  " (if (> scale 0) (strcat "1:" (itoa scale) " on " paper) (strcat "fit to " paper))))
      (princ (strcat "\nE:      " (rtos minX 2 3) " to " (rtos maxX 2 3)))
      (princ (strcat "\nN:      " (rtos minY 2 3) " to " (rtos maxY 2 3)))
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

;;; Aliases
(defun c:geopdf () (c:exportgeopdf))
(defun c:mga2020pdf () (c:exportgeopdf))

(princ "\n=======================================================")
(princ "\n Terania GeoPDF Exporter v2.0 loaded.")
(princ "\n Type EXPORTGEOPDF (or GEOPDF) to export a georeferenced PDF.")
(princ "\n=======================================================")
(princ)
