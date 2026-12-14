---
{
  "id": "bpr-recording",
  "name": "BPR 原生调试录制",
  "version": "1.0.0",
  "description": "已授权工作台原生录制。开始 args:{action:'start',screen:true或false} 必须与界面录屏勾选一致；完成一次操作后原页 {action:'stop'}，返回报告 ID。",
  "editions": [
    "超级版和旗舰版"
  ],
  "productVersion": "YonBIP PC",
  "node": "工作台",
  "nodes": [],
  "purpose": "execute",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "BPR",
        "哈勃",
        "Hubble"
      ],
      [
        "开始录制",
        "停止录制",
        "结束录制",
        "开启录像",
        "start recording",
        "stop recording"
      ]
    ]
  },
  "flow": [
    "核对录屏选择",
    "开始或停止录制",
    "停止后读取报告 ID"
  ],
  "entry": "probe.mjs"
}
---

仅用于已授权的测试操作。先确认头像菜单里的录屏选项，清除页面上无关的敏感资料。不要录登录过程。

1. 在已登录的工作台用 `script_find` 查「BPR 开始录制」。复制返回的 `invoke.script` 和 `purpose` 调用 `browser_run`，例如传 `args: {"action":"start","screen":true}`（仅限已勾选并授权录屏）。
2. 收到 `recording:true, ready:true` 后，在同一页执行一次目标操作并记下追踪号。用 `script_find` 切换到业务意图，避免把录制当作业务动作。
3. 只要录制已开始，无论操作成功失败均应立即在原页查「BPR 停止录制」，传 `args: {"action":"stop"}`。若状态不明，检查原页头像菜单及报告弹窗，不重放业务动作。
4. 保留报告弹窗，查「BPR 调试」，传入刚取得的 `reportId` 和 `traceId`，按[追踪号诊断](../bpr-trace-debug/SKILL.md)查看时间和异常。

## Related documents

[执行脚本](probe.mjs)
