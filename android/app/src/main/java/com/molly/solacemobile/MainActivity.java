package com.molly.solacemobile;

import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // 自有原生插件（拉起 Olib / SAF 目录授权与扫描），须在 super.onCreate 前注册
    registerPlugin(SolaceNativePlugin.class);
    super.onCreate(savedInstanceState);
    preferHighRefreshRate();
  }

  // 高刷新率偏好（INK-V2 §4.4 实验）：面板峰值 144Hz，但应用在前台时被切到
  // 60Hz 模式——手写「落笔到上屏」的固有延迟里，60Hz 是最大的一块。在与当前
  // 模式同分辨率的受支持模式里取刷新率最高者，写进窗口的偏好显示模式。
  // 系统是否放行由装机后的 rAF 探针判定（帧间隔均值 ≤ 8.4ms 保留，否则回退）
  private void preferHighRefreshRate() {
    Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? getDisplay() : null;
    if (display == null) {
      DisplayManager dm = getSystemService(DisplayManager.class);
      display = dm != null ? dm.getDisplay(Display.DEFAULT_DISPLAY) : null;
    }
    if (display == null) return;
    Display.Mode current = display.getMode();
    Display.Mode best = null;
    float bestRate = 0f;
    for (Display.Mode mode : display.getSupportedModes()) {
      boolean sameSize = mode.getPhysicalWidth() == current.getPhysicalWidth()
          && mode.getPhysicalHeight() == current.getPhysicalHeight();
      float rate = mode.getRefreshRate();
      if (sameSize && rate > bestRate) {
        best = mode;
        bestRate = rate;
      }
    }
    if (best == null) return;
    WindowManager.LayoutParams attrs = getWindow().getAttributes();
    attrs.preferredDisplayModeId = best.getModeId();
    attrs.preferredRefreshRate = bestRate;
    getWindow().setAttributes(attrs);
  }
}
