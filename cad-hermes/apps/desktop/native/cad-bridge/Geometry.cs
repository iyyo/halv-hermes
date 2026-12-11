using System.Text.Json;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace CadBridge;

internal static class Geometry
{
    internal static void Append(Database db, Transaction tx, JsonElement operations)
    {
        var blocks = (BlockTable)tx.GetObject(db.BlockTableId, OpenMode.ForRead);
        var model = (BlockTableRecord)tx.GetObject(blocks[BlockTableRecord.ModelSpace], OpenMode.ForWrite);
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var operation in operations.EnumerateArray())
        {
            if (!ids.Add(Wire.Id(operation, "id"))) throw new InvalidDataException("duplicate_operation");
            using Entity entity = operation.GetProperty("type").GetString() switch
            {
                "circle" => Circle(operation),
                "dimension" => Dimension(operation, db.Dimstyle),
                _ => throw new InvalidDataException("unsupported_operation"),
            };
            model.AppendEntity(entity);
            tx.AddNewlyCreatedDBObject(entity, true);
        }
    }

    private static Circle Circle(JsonElement operation)
    {
        Wire.Fields(operation, "type", "id", "center", "radius");
        var radius = Coordinate(operation.GetProperty("radius"));
        if (radius <= 0) throw new InvalidDataException("invalid_radius");
        return new Circle(Point(operation.GetProperty("center")), Vector3d.ZAxis, radius);
    }

    private static RotatedDimension Dimension(JsonElement operation, ObjectId style)
    {
        Wire.Fields(operation, "type", "id", "start", "end", "offset", "axis");
        var start = Point(operation.GetProperty("start"));
        var end = Point(operation.GetProperty("end"));
        var offset = Coordinate(operation.GetProperty("offset"));
        return operation.GetProperty("axis").GetString() switch
        {
            "x" when start.X != end.X => new RotatedDimension(0, start, end, new Point3d(start.X, offset, 0), "", style),
            "y" when start.Y != end.Y => new RotatedDimension(Math.PI / 2, start, end, new Point3d(offset, start.Y, 0), "", style),
            _ => throw new InvalidDataException("invalid_dimension"),
        };
    }

    private static Point3d Point(JsonElement point)
    {
        if (point.GetArrayLength() != 2) throw new InvalidDataException("invalid_point");
        return new Point3d(Coordinate(point[0]), Coordinate(point[1]), 0);
    }

    private static double Coordinate(JsonElement number)
    {
        var value = number.GetDouble();
        if (!double.IsFinite(value) || Math.Abs(value) > 1_000_000)
            throw new InvalidDataException("invalid_coordinate");
        return value;
    }
}
