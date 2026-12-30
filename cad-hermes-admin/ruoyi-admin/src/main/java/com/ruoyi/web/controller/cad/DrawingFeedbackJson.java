package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import tools.jackson.core.JsonParser;
import tools.jackson.core.JsonToken;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.ValueDeserializer;

/**
 * 严格校验反馈字段的 JSON 类型，避免隐式转换。
 * @author wwj
 */
final class DrawingFeedbackJson
{
    static final class PageNumber extends ValueDeserializer<Integer>
    {
        @Override
        public Integer deserialize(JsonParser parser, DeserializationContext context)
        {
            if (!parser.isExpectedNumberIntToken()) return context.reportInputMismatch(this, "页码必须为整数");
            return parser.getIntValue();
        }
    }

    static final class Coordinate extends ValueDeserializer<BigDecimal>
    {
        @Override
        public BigDecimal deserialize(JsonParser parser, DeserializationContext context)
        {
            if (!parser.currentToken().isNumeric()) return context.reportInputMismatch(this, "圈选坐标必须为数字");
            return parser.getDecimalValue();
        }
    }

    static final class Text extends ValueDeserializer<String>
    {
        @Override
        public String deserialize(JsonParser parser, DeserializationContext context)
        {
            if (!parser.hasToken(JsonToken.VALUE_STRING)) return context.reportInputMismatch(this, "反馈字段必须为字符串");
            return parser.getString();
        }
    }
}
