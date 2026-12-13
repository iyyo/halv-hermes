package com.ruoyi.web.controller.cad;

import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.Test;
import org.springframework.web.context.request.async.StandardServletAsyncWebRequest;
import org.springframework.web.context.request.async.WebAsyncUtils;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DesktopInferenceTimeoutTest
{
    @Test
    void overridesServletDeadlineForInferenceRequests() throws Exception
    {
        var attributes = new HashMap<String, Object>();
        var request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] { HttpServletRequest.class }, (proxy, method, args) -> switch (method.getName()) {
                case "getAttribute" -> attributes.get(args[0]);
                case "setAttribute" -> attributes.put((String) args[0], args[1]);
                default -> null;
            });
        var response = (HttpServletResponse) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] { HttpServletResponse.class }, (proxy, method, args) -> null);
        var timeout = new Long[1];
        var async = new StandardServletAsyncWebRequest(request, response) {
            @Override
            public void setTimeout(Long value) {
                super.setTimeout(value);
                timeout[0] = value;
            }
        };
        async.setTimeout(30_000L);
        WebAsyncUtils.getAsyncManager(request).setAsyncWebRequest(async);
        var keys = new DesktopKeys(null, null) {
            @Override
            public Long authorizedUser(String key, String device) { return null; }
        };
        var controller = new DesktopInferenceController(keys, null, null, "", "");
        var result = controller.chat(null, null, null, Map.of(), request);
        assertEquals(401, result.getStatusCode().value());
        assertEquals(900_000L, timeout[0]);
    }
}
