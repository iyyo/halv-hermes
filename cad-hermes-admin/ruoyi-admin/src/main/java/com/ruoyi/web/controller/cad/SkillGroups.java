package com.ruoyi.web.controller.cad;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;

import com.alibaba.fastjson2.JSON;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** @author wwj */
@Service
public class SkillGroups
{
    private static final String ID = "[a-z][a-z0-9-]{0,63}";
    private static final String VERSION = "[0-9]{1,8}[.][0-9]{1,8}[.][0-9]{1,8}";
    private final JdbcTemplate jdbc;
    private final SkillPackages packages;

    public SkillGroups(JdbcTemplate jdbc, SkillPackages packages)
    {
        this.jdbc = jdbc;
        this.packages = packages;
    }

    public record Member(String skillId, String version, String routeDescription, boolean automaticRouting) { }

    public record Definition(String name, String routeDescription, List<String> examples, List<String> exclusions,
        boolean automaticRouting, int sortOrder, List<Member> members) { }

    public record AdminGroup(String groupId, int latestRevision, Integer publishedRevision, Definition definition,
        Definition publishedDefinition, List<Integer> revisions) { }

    public record CatalogMember(String skillId, String version, String routeDescription, boolean automaticRouting,
        SkillPackages.Manifest manifest, String sha256, long sizeBytes) { }

    public record CatalogGroup(String groupId, int revision, String name, String routeDescription,
        List<String> examples, List<String> exclusions, boolean automaticRouting, int sortOrder,
        List<CatalogMember> members) { }

    public record Catalog(int schemaVersion, String catalogRevision, List<CatalogGroup> groups) { }

    @Transactional
    public List<AdminGroup> list()
    {
        initializeDefaults();
        return jdbc.query("select group_id, latest_revision, published_revision from cad_skill_group order by group_id",
            (row, index) -> {
                String groupId = row.getString("group_id");
                int latest = row.getInt("latest_revision");
                Integer published = (Integer) row.getObject("published_revision");
                Definition definition = jdbc.query("select definition from cad_skill_group_revision where group_id = ? and revision = ?",
                    (revision, number) -> JSON.parseObject(revision.getString("definition"), Definition.class), groupId, latest)
                    .stream().findFirst().orElse(null);
                Definition publishedDefinition = published == null ? null : revision(groupId, published);
                List<Integer> revisions = jdbc.queryForList("select revision from cad_skill_group_revision "
                    + "where group_id = ? order by revision desc", Integer.class, groupId);
                return new AdminGroup(groupId, latest, published, definition, publishedDefinition, revisions);
            });
    }

    public Definition load(String groupId, int revision)
    {
        return revision(groupId, revision);
    }

    private void initializeDefaults()
    {
        var releases = packages.list(true);
        var defaults = List.of(
            new DefaultGroup("three-dimensional-modeling", "三维建模与检查", "设计和检查零件、装配体、二维轮廓与隐式曲面。",
                List.of("cad", "parametric-modeling", "implicits"), 1),
            new DefaultGroup("engineering-drawing", "工程制图与识读", "绘制、编辑和还原 CAD 图纸，查询算量、审图批注、版本比对与批量导出。",
                List.of("omnicad-drafting", "engineering-drawing", "maiyulao-cad"), 2),
            new DefaultGroup("analysis-simulation", "分析与仿真", "分析零件应力和变形，编写与检查机器人仿真场景。",
                List.of("fea", "robot-simulation"), 3),
            new DefaultGroup("electronic-design", "电子设计", "设计和检查 PCB 电路板。", List.of("pcb"), 4),
            new DefaultGroup("manufacturing", "制造与加工", "生成三维打印切片，检查钣金切割与加工要求。",
                List.of("print3d", "sendcutsend"), 5),
            new DefaultGroup("rendering-presentation", "渲染与展示", "生成 CAD 模型的渲染图和展示材料。", List.of("render"), 6));
        for (DefaultGroup group : defaults)
        {
            Integer count = jdbc.queryForObject("select count(*) from cad_skill_group where group_id = ?", Integer.class, group.id());
            if (count != null && count > 0) continue;
            List<Member> members = releases.stream().filter(release -> group.ids().contains(release.manifest().skillId()))
                .sorted(java.util.Comparator.comparingInt(release -> group.ids().indexOf(release.manifest().skillId())))
                .map(release -> new Member(release.manifest().skillId(), release.manifest().version(),
                    release.manifest().description().isBlank() ? release.manifest().name() : release.manifest().description(), false))
                .toList();
            Definition definition = new Definition(group.name(), group.description(), List.of(), List.of(), false,
                group.order(), members);
            if (jdbc.update("insert ignore into cad_skill_group(group_id, latest_revision, published_revision) values (?, 1, null)", group.id()) == 1)
                jdbc.update("insert into cad_skill_group_revision(group_id, revision, definition, created_by) values (?, 1, ?, 'admin')",
                    group.id(), JSON.toJSONString(definition));
        }
    }

    @Transactional
    public int save(String groupId, Definition input, String username)
    {
        if (groupId == null || !groupId.matches(ID)) throw new IllegalArgumentException("技能组标识无效");
        Definition definition = normalize(input);
        jdbc.update("insert ignore into cad_skill_group(group_id, latest_revision, published_revision) values (?, 0, null)", groupId);
        Integer latest = jdbc.queryForObject("select latest_revision from cad_skill_group where group_id = ? for update",
            Integer.class, groupId);
        int revision = latest + 1;
        jdbc.update("insert into cad_skill_group_revision(group_id, revision, definition, created_by) values (?, ?, ?, ?)",
            groupId, revision, JSON.toJSONString(definition), username);
        jdbc.update("update cad_skill_group set latest_revision = ? where group_id = ?", revision, groupId);
        return revision;
    }

    @Transactional
    public boolean publish(String groupId, int revision)
    {
        Definition definition = revision(groupId, revision);
        if (definition == null) return false;
        validatePublishedDefinition(definition);
        return jdbc.update("update cad_skill_group set published_revision = ? where group_id = ?", revision, groupId) == 1;
    }

    public boolean withdraw(String groupId)
    {
        return jdbc.update("update cad_skill_group set published_revision = null where group_id = ? and published_revision is not null",
            groupId) == 1;
    }

    public Catalog catalog()
    {
        List<CatalogGroup> groups = new ArrayList<>();
        for (var row : jdbc.query("select group_id, published_revision from cad_skill_group "
                + "where published_revision is not null order by group_id", (result, index) ->
                    Map.entry(result.getString("group_id"), result.getInt("published_revision"))))
        {
            Definition definition = revision(row.getKey(), row.getValue());
            if (definition == null || definition.members().isEmpty()) continue;
            List<CatalogMember> members = new ArrayList<>();
            for (Member member : definition.members())
            {
                var release = packages.availableRelease(member.skillId(), member.version());
                if (release == null || (!release.online() && !packages.wasPublished(member.skillId(), member.version())))
                { members.clear(); break; }
                members.add(new CatalogMember(member.skillId(), member.version(), member.routeDescription(),
                    member.automaticRouting(), release.manifest(), release.sha256(), release.sizeBytes()));
            }
            if (members.size() != definition.members().size()) continue;
            groups.add(new CatalogGroup(row.getKey(), row.getValue(), definition.name(), definition.routeDescription(),
                definition.examples(), definition.exclusions(), definition.automaticRouting(), definition.sortOrder(), members));
        }
        groups.sort(Comparator.comparingInt(CatalogGroup::sortOrder).thenComparing(CatalogGroup::groupId));
        String content = JSON.toJSONString(Map.of("schemaVersion", 1, "groups", groups));
        return new Catalog(1, "catalog-" + digest(content).substring(0, 24), List.copyOf(groups));
    }

    public boolean packageInPublishedCatalog(String skillId, String version)
    {
        return catalog().groups().stream().flatMap(group -> group.members().stream())
            .anyMatch(member -> member.skillId().equals(skillId) && member.version().equals(version));
    }

    private Definition revision(String groupId, int revision)
    {
        return jdbc.query("select definition from cad_skill_group_revision where group_id = ? and revision = ?",
            (row, index) -> JSON.parseObject(row.getString("definition"), Definition.class), groupId, revision)
            .stream().findFirst().orElse(null);
    }

    private record DefaultGroup(String id, String name, String description, List<String> ids, int order) { }

    private void validatePublishedDefinition(Definition definition)
    {
        if (definition.members().isEmpty()) throw new IllegalArgumentException("技能组至少需要一个成员");
        if (definition.automaticRouting() && definition.members().stream().noneMatch(Member::automaticRouting))
            throw new IllegalArgumentException("自动路由组至少需要一个启用自动路由的技能");
        for (Member member : definition.members())
        {
            var release = packages.availableRelease(member.skillId(), member.version());
            if (release == null || (!release.online() && !packages.wasPublished(member.skillId(), member.version())))
                throw new IllegalArgumentException("技能成员必须绑定已上架过的精确版本");
            if (release.manifest().runtime().tools().stream().anyMatch(tool -> !packages.hostTools().containsKey(tool)))
                throw new IllegalArgumentException("技能包包含未注册的宿主工具");
        }
    }

    private static Definition normalize(Definition input)
    {
        if (input == null) throw new IllegalArgumentException("技能组配置不能为空");
        String name = text(input.name(), 120, "请输入技能组名称");
        String description = text(input.routeDescription(), 500, "请输入路由说明");
        List<String> examples = lines(input.examples(), "典型任务");
        List<String> exclusions = lines(input.exclusions(), "排除场景");
        List<Member> members = input.members() == null ? List.of() : input.members();
        if (members.size() > 24) throw new IllegalArgumentException("每个技能组最多 24 个技能");
        var ids = new java.util.HashSet<String>();
        for (Member member : members)
        {
            if (member == null || member.skillId() == null || !member.skillId().matches(ID)
                || member.version() == null || !member.version().matches(VERSION) || !ids.add(member.skillId()))
                throw new IllegalArgumentException("技能成员标识或版本无效，且同一技能只能加入一次");
            text(member.routeDescription(), 500, "请填写每个技能的路由说明");
        }
        if (input.sortOrder() < 0 || input.sortOrder() > 999) throw new IllegalArgumentException("排序范围须为 0 至 999");
        return new Definition(name, description, examples, exclusions, input.automaticRouting(), input.sortOrder(), List.copyOf(members));
    }

    private static List<String> lines(List<String> values, String label)
    {
        if (values == null) return List.of();
        if (values.size() > 12) throw new IllegalArgumentException(label + "最多 12 条");
        return values.stream().map(value -> text(value, 240, label + "内容无效")).toList();
    }

    private static String text(String value, int max, String message)
    {
        String result = value == null ? "" : value.strip();
        if (result.isEmpty() || result.length() > max) throw new IllegalArgumentException(message);
        return result;
    }

    private static String digest(String value)
    {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException exception) { throw new IllegalStateException(exception); }
    }
}
