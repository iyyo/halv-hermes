package com.ruoyi.web.filter;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import jakarta.servlet.AsyncContext;
import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import static org.junit.jupiter.api.Assertions.*;

/** Correlation and async completion regression checks. @author wwj */
class RequestLogFilterTest
{
    @Test
    void correlatesAsyncCompletionAndClearsThreadContext() throws Exception
    {
        Map<String, String> headers = new HashMap<>();
        var listeners = new ArrayList<AsyncListener>();
        AsyncContext context = (AsyncContext) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[]{AsyncContext.class}, (proxy, method, args) -> {
                if (method.getName().equals("addListener")) listeners.add((AsyncListener) args[0]);
                return null;
            });
        HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[]{HttpServletRequest.class}, (proxy, method, args) -> switch (method.getName()) {
                case "getHeader" -> "request-1234567890";
                case "getMethod" -> "POST";
                case "getRequestURI" -> "/cad/desktop/v1/chat/completions";
                case "isAsyncStarted" -> true;
                case "getAsyncContext" -> context;
                default -> null;
            });
        HttpServletResponse response = (HttpServletResponse) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[]{HttpServletResponse.class}, (proxy, method, args) -> {
                if (method.getName().equals("setHeader")) headers.put((String) args[0], (String) args[1]);
                return method.getName().equals("getStatus") ? 200 : null;
            });
        Logger logger = (Logger) LoggerFactory.getLogger(RequestLogFilter.class);
        ListAppender<ILoggingEvent> records = new ListAppender<>();
        records.start();
        logger.addAppender(records);
        try
        {
            new RequestLogFilter().doFilterInternal(request, response, (req, res) ->
                assertEquals("request-1234567890", MDC.get("requestId")));
            assertEquals("request-1234567890", headers.get("X-Request-Id"));
            assertNull(MDC.get("requestId"));
            assertEquals(1, records.list.size());
            listeners.get(0).onComplete(new AsyncEvent(context));
            listeners.get(0).onComplete(new AsyncEvent(context));
            assertEquals(2, records.list.size());
            assertTrue(records.list.get(1).getFormattedMessage().contains("request_end requestId=request-1234567890"));
        }
        finally
        {
            logger.detachAppender(records);
            records.stop();
            MDC.remove("requestId");
        }
    }
}
