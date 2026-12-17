using Maestro.CustomSongs.Unity;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Maestro.CustomSongs.Editor
{
    /// <summary>Builds Assets/Scenes/CustomSongsTest.unity. Batch: -executeMethod Maestro.CustomSongs.Editor.SceneBuilder.Build</summary>
    public static class SceneBuilder
    {
        public const string ScenePath = "Assets/Scenes/CustomSongsTest.unity";

        [MenuItem("Maestro/Build Custom Songs Test Scene")]
        public static void Build()
        {
            var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
            var cam = Camera.main;
            cam.transform.position = new Vector3(0f, 6f, -6f);
            cam.transform.rotation = Quaternion.Euler(35f, 0f, 0f);

            var hitLine = GameObject.CreatePrimitive(PrimitiveType.Cube);
            hitLine.name = "Hit line";
            hitLine.transform.localScale = new Vector3(5.2f, 0.05f, 0.1f);

            var player = new GameObject("CustomSongsPlayer");
            player.AddComponent<AudioSource>();
            player.AddComponent<CustomSongsPlayer>();

            EditorSceneManager.SaveScene(scene, ScenePath);
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(ScenePath, true) };
            AssetDatabase.SaveAssets();
            Debug.Log("[CustomSongs] built " + ScenePath);
        }
    }
}
