// 22mm 管夹式手机支架（P1 示例）
// 带 // [min:max] 注释的变量会自动生成参数滑块
$fn = 64;

pipeDiaMm = 22;       // [16:30]
clampWallMm = 3;      // [2:6]
clampHeightMm = 20;   // [12:30]
armLengthMm = 60;     // [40:90]
phoneWidthMm = 76;    // [60:95]
angleDeg = 45;        // [20:70]
lipHeightMm = 12;     // [6:20]
lipThicknessMm = 4;   // [3:6]

module clamp_body() {
    difference() {
        cylinder(d = pipeDiaMm + 2 * clampWallMm, h = clampHeightMm, center = true);
        cylinder(d = pipeDiaMm, h = clampHeightMm + 2, center = true);
        // 单侧开口，形成 C 形夹
        translate([(pipeDiaMm + clampWallMm) / 2, 0, 0])
            cube([clampWallMm + 2, 4, clampHeightMm + 2], center = true);
    }
}

module arm_body() {
    // 内端贴在管夹外缘，并向 +X 倾斜 angleDeg 度
    translate([pipeDiaMm / 2 + clampWallMm - 2, 0, 0])
        rotate([0, angleDeg - 90, 0])
            translate([armLengthMm / 2, 0, 0]) {
                cube([armLengthMm, phoneWidthMm, lipThicknessMm], center = true);
                // 末端挡边
                translate([armLengthMm / 2 - lipThicknessMm / 2, 0, lipHeightMm / 2])
                    cube([lipThicknessMm, phoneWidthMm, lipHeightMm], center = true);
            }
}

translate([0, 0, clampHeightMm / 2])
    union() {
        clamp_body();
        arm_body();
    }
