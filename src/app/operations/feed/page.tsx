import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listBatches, listFinishedGoods, listIngredients, listRecipes, listStockMovements } from "@/lib/services/feed";
import { addBatchAction, addIngredientAction, addRecipeAction, addStockAction, completeBatchAction } from "@/app/actions";
import { label, shortDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function FeedPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const divisions = await listDivisions(actor);
  const division = divisions.find((item) => /feed|mill/i.test(item.name)) ?? divisions[0];
  const canWrite = hasCapability(actor, "ops:write");
  const canSeeRecipes = hasCapability(actor, "recipe:read");

  const [ingredients, batches, finishedGoods, movements] = await Promise.all([
    listIngredients(actor),
    listBatches(actor, division?.id),
    listFinishedGoods(actor),
    listStockMovements(actor)
  ]);
  const recipes = canSeeRecipes ? await listRecipes(actor) : [];

  return (
    <AppShell actor={actor} title="Feed mill" subtitle="Ingredients, controlled recipes, batches and finished stock.">
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{ingredients.length}</b>
          <span>Ingredients</span>
        </div>
        <div className="stat">
          <b>{batches.filter((batch) => batch.status === "IN_PROGRESS").length}</b>
          <span>Batches in progress</span>
        </div>
        <div className="stat">
          <b>{finishedGoods.reduce((total, good) => total + good.balance, 0).toFixed(1)}</b>
          <span>Finished feed (kg)</span>
        </div>
      </div>

      <h2>Ingredient stock</h2>
      <div className="card scroll">
        {ingredients.length === 0 ? (
          <p className="empty">No ingredients recorded yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Ingredient</th>
                <th>Stock</th>
                <th>Reorder at</th>
                <th>Supplier</th>
              </tr>
            </thead>
            <tbody>
              {ingredients.map((ingredient) => (
                <tr key={ingredient.id}>
                  <td>{ingredient.name}</td>
                  <td>
                    <strong>
                      {ingredient.balance.toFixed(2)} {ingredient.unit}
                    </strong>
                  </td>
                  <td>{ingredient.reorderLevel ? `${ingredient.reorderLevel.toString()} ${ingredient.unit}` : "—"}</td>
                  <td>{ingredient.supplier?.name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {canWrite ? (
        <div className="card">
          <details>
            <summary>Add an ingredient</summary>
            <form action={addIngredientAction}>
              <div className="form-grid two">
                <div>
                  <label htmlFor="ingredientName">Name</label>
                  <input id="ingredientName" name="name" required maxLength={80} />
                </div>
                <div>
                  <label htmlFor="ingredientUnit">Unit</label>
                  <input id="ingredientUnit" name="unit" defaultValue="kg" maxLength={20} />
                </div>
              </div>
              <label htmlFor="reorderLevel">Reorder level</label>
              <input id="reorderLevel" name="reorderLevel" type="number" min={0} step="0.001" />
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save ingredient
              </button>
            </form>
          </details>

          <details>
            <summary>Record stock received or an adjustment</summary>
            <form action={addStockAction}>
              <label htmlFor="stockDivision">Division</label>
              <select id="stockDivision" name="divisionId" defaultValue={division?.id} required>
                {divisions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <label htmlFor="stockIngredient">Ingredient</label>
              <select id="stockIngredient" name="ingredientId" required>
                {ingredients.map((ingredient) => (
                  <option key={ingredient.id} value={ingredient.id}>
                    {ingredient.name} ({ingredient.balance.toFixed(2)} {ingredient.unit})
                  </option>
                ))}
              </select>
              <div className="form-grid two">
                <div>
                  <label htmlFor="stockKind">Entry</label>
                  <select id="stockKind" name="kind" defaultValue="INGREDIENT_IN">
                    <option value="INGREDIENT_IN">Stock received</option>
                    <option value="ADJUSTMENT">Correction</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="stockQuantity">Quantity</label>
                  <input id="stockQuantity" name="quantity" type="number" step="0.001" required />
                </div>
              </div>
              <label htmlFor="stockNotes">Reason (required for a correction)</label>
              <input id="stockNotes" name="notes" maxLength={500} />
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save stock entry
              </button>
            </form>
          </details>
        </div>
      ) : null}

      <h2>Recipes</h2>
      <div className="card">
        {!canSeeRecipes ? (
          <p className="empty">Recipe access is restricted to authorised users.</p>
        ) : (
          <>
            {recipes.length === 0 ? <p className="empty">No recipes recorded.</p> : null}
            <ul className="list">
              {recipes.map((recipe) => (
                <li key={recipe.id}>
                  <div>
                    <strong>{recipe.name}</strong>
                    <div className="muted">
                      version {recipe.version} · {recipe.items.length} ingredients
                      {recipe.species ? ` · ${recipe.species}` : ""}
                    </div>
                  </div>
                  <span className={recipe.isActive ? "badge ok" : "badge"}>
                    {recipe.isActive ? "active" : "inactive"}
                  </span>
                </li>
              ))}
            </ul>

            {canWrite ? (
              <details>
                <summary>Record a recipe version</summary>
                <form action={addRecipeAction}>
                  <div className="form-grid two">
                    <div>
                      <label htmlFor="recipeName">Recipe name</label>
                      <input id="recipeName" name="name" required maxLength={120} />
                    </div>
                    <div>
                      <label htmlFor="recipeSpecies">Species</label>
                      <input id="recipeSpecies" name="species" maxLength={60} />
                    </div>
                  </div>
                  {[0, 1, 2].map((index) => (
                    <div className="form-grid two" key={index}>
                      <div>
                        <label htmlFor={`recipeIngredient-${index}`}>Ingredient {index + 1}</label>
                        <select id={`recipeIngredient-${index}`} name="ingredientId" defaultValue="">
                          <option value="">—</option>
                          {ingredients.map((ingredient) => (
                            <option key={ingredient.id} value={ingredient.id}>
                              {ingredient.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`recipeQuantity-${index}`}>Quantity (kg)</label>
                        <input id={`recipeQuantity-${index}`} name="quantity" type="number" step="0.001" min={0} />
                      </div>
                    </div>
                  ))}
                  <label htmlFor="recipeNotes">Notes</label>
                  <textarea id="recipeNotes" name="notes" />
                  <button className="btn" type="submit" style={{ marginTop: 12 }}>
                    Save recipe
                  </button>
                </form>
              </details>
            ) : null}
          </>
        )}
      </div>

      <h2>Production batches</h2>
      <div className="card">
        {batches.length === 0 ? <p className="empty">No batches recorded.</p> : null}
        {batches.map((batch) => (
          <div key={batch.id} className="card" style={{ margin: "8px 0" }}>
            <div className="spread">
              <div>
                <strong>{batch.batchCode}</strong>
                <div className="muted">
                  {batch.division.name} · {shortDate(batch.plannedAt)}
                  {batch.recipe && canSeeRecipes ? ` · ${batch.recipe.name} v${batch.recipe.version}` : ""}
                </div>
              </div>
              <span className={batch.status === "COMPLETED" ? "badge ok" : "badge warn"}>{label(batch.status)}</span>
            </div>
            <div className="muted">
              {batch.items.map((item) => `${item.ingredient.name} ${item.quantity.toString()} ${item.unit}`).join(" · ")}
            </div>
            {batch.outputKg ? <div className="muted">Output: {batch.outputKg.toString()} kg</div> : null}
            {canWrite && batch.status === "IN_PROGRESS" ? (
              <details>
                <summary>Complete batch</summary>
                <form action={completeBatchAction}>
                  <input type="hidden" name="id" value={batch.id} />
                  <div className="form-grid two">
                    <div>
                      <label htmlFor={`output-${batch.id}`}>Output (kg)</label>
                      <input id={`output-${batch.id}`} name="outputKg" type="number" step="0.001" min={0.001} required />
                    </div>
                    <div>
                      <label htmlFor={`bags-${batch.id}`}>Bag count</label>
                      <input id={`bags-${batch.id}`} name="bagCount" type="number" min={1} />
                    </div>
                    <div>
                      <label htmlFor={`quality-${batch.id}`}>Quality inspection</label>
                      <select id={`quality-${batch.id}`} name="qualityResult" defaultValue="">
                        <option value="">Not inspected</option>
                        <option value="PASS">Pass</option>
                        <option value="CONDITIONAL">Conditional</option>
                        <option value="FAIL">Fail</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`qualityNotes-${batch.id}`}>Quality notes</label>
                      <input id={`qualityNotes-${batch.id}`} name="qualityNotes" maxLength={1000} />
                    </div>
                  </div>
                  <button className="btn" type="submit" style={{ marginTop: 10 }}>
                    Complete batch
                  </button>
                </form>
              </details>
            ) : null}
          </div>
        ))}

        {canWrite && division ? (
          <details>
            <summary>Start a batch</summary>
            <form action={addBatchAction}>
              <input type="hidden" name="divisionId" value={division.id} />
              {canSeeRecipes && recipes.length > 0 ? (
                <>
                  <label htmlFor="batchRecipe">Use a saved recipe (optional)</label>
                  <select id="batchRecipe" name="recipeId" defaultValue="">
                    <option value="">Enter ingredients manually</option>
                    {recipes
                      .filter((recipe) => recipe.isActive)
                      .map((recipe) => (
                        <option key={recipe.id} value={recipe.id}>
                          {recipe.name} v{recipe.version}
                        </option>
                      ))}
                  </select>
                </>
              ) : null}
              {[0, 1, 2].map((index) => (
                <div className="form-grid two" key={index}>
                  <div>
                    <label htmlFor={`batchIngredient-${index}`}>Ingredient {index + 1}</label>
                    <select id={`batchIngredient-${index}`} name="ingredientId" defaultValue="">
                      <option value="">—</option>
                      {ingredients.map((ingredient) => (
                        <option key={ingredient.id} value={ingredient.id}>
                          {ingredient.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`batchQuantity-${index}`}>Quantity (kg)</label>
                    <input id={`batchQuantity-${index}`} name="quantity" type="number" step="0.001" min={0} />
                  </div>
                </div>
              ))}
              <label htmlFor="batchNotes">Notes</label>
              <input id="batchNotes" name="notes" maxLength={1000} />
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Start batch
              </button>
            </form>
          </details>
        ) : null}
      </div>

      <h2>Finished stock</h2>
      <div className="card scroll">
        {finishedGoods.length === 0 ? <p className="empty">No finished stock yet.</p> : null}
        {finishedGoods.length > 0 ? (
          <table className="table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Balance</th>
                <th>Linked product</th>
              </tr>
            </thead>
            <tbody>
              {finishedGoods.map((good) => (
                <tr key={good.id}>
                  <td>{good.name}</td>
                  <td>
                    {good.balance.toFixed(2)} {good.unit}
                  </td>
                  <td>{good.product?.name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>

      <h2>Recent stock movements</h2>
      <div className="card scroll">
        {movements.length === 0 ? <p className="empty">No movements recorded.</p> : null}
        {movements.length > 0 ? (
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Item</th>
                <th>Movement</th>
                <th>Quantity</th>
              </tr>
            </thead>
            <tbody>
              {movements.slice(0, 20).map((movement) => (
                <tr key={movement.id}>
                  <td>{shortDate(movement.occurredAt)}</td>
                  <td>{movement.ingredient?.name ?? movement.finishedGood?.name ?? "—"}</td>
                  <td>{label(movement.kind)}</td>
                  <td>
                    {movement.quantity.toString()} {movement.unit}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </AppShell>
  );
}
