package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.io.InputStream;
import com.alibaba.fastjson2.JSON;
import com.ruoyi.common.core.domain.AjaxResult;

/** Validates a bounded Responses test stream through its terminal event. */
final class DesktopModelStreamTest
{
    private DesktopModelStreamTest() { }

    static AjaxResult validate(InputStream input) throws IOException
    {
        StringBuilder line = new StringBuilder();
        for (int count = 0; count < 262144; count++)
        {
            int value = input.read();
            if (value == -1) break;
            if (value != '\n')
            {
                line.append((char) value);
                continue;
            }
            String event = line.toString().strip();
            line.setLength(0);
            if (!event.startsWith("data:")) continue;
            var json = JSON.parseObject(event.substring(5).strip());
            String type = json.getString("type");
            if ("response.completed".equals(type))
            {
                var response = json.getJSONObject("response");
                if (response != null && "completed".equals(response.getString("status"))
                    && response.getJSONArray("output") != null && !response.getJSONArray("output").isEmpty())
                    return AjaxResult.success("模型接口连通");
                return AjaxResult.error("上游没有返回聊天结果");
            }
            if ("response.failed".equals(type) || "error".equals(type))
                return AjaxResult.error("上游模型测试失败");
        }
        return AjaxResult.error("上游未返回完整的模型测试结果");
    }
}
