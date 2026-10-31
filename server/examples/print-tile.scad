// 50×30×4mm 多件排盘演示牌（8-up 示例）
// 带 // [min:max] 注释的变量会自动生成参数滑块
$fn = 64;

tileWidthMm = 50;      // [30:80]
tileDepthMm = 30;      // [20:60]
tileThicknessMm = 4;   // [3:10]
cornerRadiusMm = 6;    // [2:12]
holeDiaMm = 6;         // [3:10]

module rounded_plate() {
    hull()
        for (x = [cornerRadiusMm, tileWidthMm - cornerRadiusMm])
            for (y = [cornerRadiusMm, tileDepthMm - cornerRadiusMm])
                translate([x, y, 0])
                    cylinder(r = cornerRadiusMm, h = tileThicknessMm);
}

difference() {
    rounded_plate();
    translate([tileWidthMm / 2, tileDepthMm / 2, -1])
        cylinder(d = holeDiaMm, h = tileThicknessMm + 2);
}
