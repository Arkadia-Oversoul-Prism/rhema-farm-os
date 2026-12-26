import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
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

  const lowStock = ingredients.filter(
    (ingredient) => ingredient.reorderLevel !== null && ingredient.balance <= Number(ingredient.reorderLevel)
  );
  const inProgress = batches.filter((batch) => batch.status === "IN_PROGRESS");
  const finishedTotal = finishedGoods.reduce((total, good) => total + good.balance, 0);

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations · Feed mill"
      title="Feed mill"
      subtitle="Ingredients, restricted recipes, production batches, quality and finished stock."
      crumbs={[{ href: "/operations", label: "Operations" }, { label: "Feed mill" }]}
      actions={
        canWrite ? (
          <a className="btn small" href="#ingredients">
            Record stock
          </a>
        ) : undefined
      }
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Ingredients</span>
          <span className="value">{ingredients.length}</span>
          <span className="hint">{lowStock.length} at or below reorder level</span>
        </div>
        <div className="kpi">
          <span className="label">Batches in progress</span>
          <span className="value">{inProgress.length}</span>
          <span className="hint">{batches.length} batch record(s)</span>
        </div>
        <div className="kpi">
          <span className="label">Finished feed</span>
          <span className="value">{finishedTotal.toFixed(1)}</span>
          <span className="hint">kg in recorded stock</span>
        </div>
        <div className="kpi">
          <span className="label">Stock movements</span>
          <span className="value">{movements.length}</span>
          <span className="hint">Recorded movements visible to you</span>
        </div>
      </div>

      {lowStock.length > 0 ? (
        <div className="alert warn">
          <strong>{lowStock.length} ingredient(s) at or below reorder level:</strong>{" "}
          {lowStock.map((ingredient) => `${ingredient.name} (${ingredient.balance.toFixed(2)} ${ingredient.unit})`).join(", ")}.
        </div>
      ) : null}

      <Section title="Ingredient stock" id="ingredients" hint="Balances are derived from recorded stock movements. Stock never goes negative.">
        <div className="card scroll">
          {ingredients.length === 0 ? (
            <EmptyState title="No ingredient recorded">Add the first ingredient, then record stock received.</EmptyState>
          ) : (
            <table className="table responsive">
              <thead>
                <tr>
                  <th>Ingredient</th>
                  <th className="num">Stock</th>
                  <th>Reorder at</th>
                  <th>Supplier</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {ingredients.map((ingredient) => {
                  const low =
                    ingredient.reorderLevel !== null && ingredient.balance <= Number(ingredient.reorderLevel);
                  return (
                    <tr key={ingredient.id}>
                      <td data-label="Ingredient">
                        <strong>{ingredient.name}</strong>
                      </td>
                      <td data-label="Stock" className="num">
                        <strong>
                          {ingredient.balance.toFixed(2)} {ingredient.unit}
                        </strong>
                      </td>
                      <td data-label="Reorder at">
                        {ingredient.reorderLevel !== null ? `${Number(ingredient.reorderLevel)} ${ingredient.unit}` : "—"}
                      </td>
                      <td data-label="Supplier">{ingredient.supplier?.name ?? "—"}</td>
                      <td data-label="State">
                        {low ? <Badge tone="danger">reorder</Badge> : <Badge tone="ok">available</Badge>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {canWrite ? (
          <div className="card">
            <Detail id="add-ingredient" summary="Add an ingredient">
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
                <input id="reorderLevel" name="reorderLevel" type="number" min={0} step="0.001" inputMode="decimal" />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save ingredient
                </button>
              </form>
            </Detail>

            <Detail id="stock-entry" summary="Record stock received or an adjustment">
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
                    <input id="stockQuantity" name="quantity" type="number" step="0.001" required inputMode="decimal" />
                  </div>
                </div>
                <label htmlFor="stockNotes">Reason (required for a correction)</label>
                <input id="stockNotes" name="notes" maxLength={500} />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save stock entry
                </button>
              </form>
            </Detail>
          </div>
        ) : null}
      </Section>

      <Section title="Recipes" hint="Proprietary formulations are restricted to authorised users.">
        <div className="card">
          {!canSeeRecipes ? (
            <div className="card dark" style={{ margin: 0 }}>
              <strong>Recipe access is restricted</strong>
              <p className="muted" style={{ marginBottom: 0 }}>
                This account can operate the feed mill without seeing the proprietary formulations. Batch records
                never expose recipe contents to unauthorised users.
              </p>
            </div>
          ) : (
            <>
              {recipes.length === 0 ? <p className="empty">No recipe recorded.</p> : null}
              <ul className="list">
                {recipes.map((recipe) => (
                  <li key={recipe.id}>
                    <div>
                      <span className="title">{recipe.name}</span>
                      <div className="muted">
                        version {recipe.version} · {recipe.items.length} ingredient(s)
                        {recipe.species ? ` · ${recipe.species}` : ""}
                      </div>
                    </div>
                    <Badge tone={recipe.isActive ? "ok" : "outline"}>{recipe.isActive ? "active" : "inactive"}</Badge>
                  </li>
                ))}
              </ul>

              {canWrite ? (
                <Detail id="add-recipe" summary="Record a recipe version">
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
                          <input
                            id={`recipeQuantity-${index}`}
                            name="quantity"
                            type="number"
                            step="0.001"
                            min={0}
                            inputMode="decimal"
                          />
                        </div>
                      </div>
                    ))}
                    <label htmlFor="recipeNotes">Notes</label>
                    <textarea id="recipeNotes" name="notes" />
                    <button className="btn" type="submit" style={{ marginTop: 12 }}>
                      Save recipe
                    </button>
                  </form>
                </Detail>
              ) : null}
            </>
          )}
        </div>
      </Section>

      <Section title="Production batches" hint="Consumption and output are recorded inside a serializable transaction.">
        <div className="stack">
          {batches.length === 0 ? (
            <div className="card">
              <EmptyState title="No batch recorded">Start a batch to consume ingredients and produce finished feed.</EmptyState>
            </div>
          ) : null}
          {batches.map((batch) => (
            <div key={batch.id} className="card">
              <div className="spread">
                <div>
                  <strong>{batch.batchCode}</strong>
                  <div className="muted">
                    {batch.division.name} · planned {shortDate(batch.plannedAt)}
                    {batch.recipe && canSeeRecipes ? ` · ${batch.recipe.name} v${batch.recipe.version}` : ""}
                  </div>
                </div>
                <Badge tone={batch.status === "COMPLETED" ? "ok" : batch.status === "FAILED" ? "danger" : "warn"}>
                  {label(batch.status)}
                </Badge>
              </div>
              <div className="muted">
                {batch.items.map((item) => `${item.ingredient.name} ${Number(item.quantity)} ${item.unit}`).join(" · ")}
              </div>
              {batch.outputKg ? <div className="muted">Output: {Number(batch.outputKg)} kg</div> : null}
              {canWrite && batch.status === "IN_PROGRESS" ? (
                <Detail id={`complete-${batch.id}`} summary="Complete batch and record quality">
                  <form action={completeBatchAction}>
                    <input type="hidden" name="id" value={batch.id} />
                    <div className="form-grid two">
                      <div>
                        <label htmlFor={`output-${batch.id}`}>Output (kg)</label>
                        <input
                          id={`output-${batch.id}`}
                          name="outputKg"
                          type="number"
                          step="0.001"
                          min={0.001}
                          required
                          inputMode="decimal"
                        />
                      </div>
                      <div>
                        <label htmlFor={`bags-${batch.id}`}>Bag count</label>
                        <input id={`bags-${batch.id}`} name="bagCount" type="number" min={1} inputMode="numeric" />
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
                </Detail>
              ) : null}
            </div>
          ))}

          {canWrite && division ? (
            <div className="card">
              <Detail id="start-batch" summary="Start a batch">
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
                        <input
                          id={`batchQuantity-${index}`}
                          name="quantity"
                          type="number"
                          step="0.001"
                          min={0}
                          inputMode="decimal"
                        />
                      </div>
                    </div>
                  ))}
                  <label htmlFor="batchNotes">Notes</label>
                  <input id="batchNotes" name="notes" maxLength={1000} />
                  <button className="btn" type="submit" style={{ marginTop: 12 }}>
                    Start batch
                  </button>
                </form>
              </Detail>
            </div>
          ) : null}
        </div>
      </Section>

      <div className="grid two">
        <Section title="Finished stock">
          <div className="card scroll">
            {finishedGoods.length === 0 ? (
              <p className="empty">No finished stock yet.</p>
            ) : (
              <table className="table responsive">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Balance</th>
                    <th>Linked product</th>
                  </tr>
                </thead>
                <tbody>
                  {finishedGoods.map((good) => (
                    <tr key={good.id}>
                      <td data-label="Item">{good.name}</td>
                      <td data-label="Balance" className="num">
                        {good.balance.toFixed(2)} {good.unit}
                      </td>
                      <td data-label="Product">{good.product?.name ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Section>

        <Section title="Recent stock movements">
          <div className="card scroll">
            {movements.length === 0 ? (
              <p className="empty">No movement recorded.</p>
            ) : (
              <ul className="list tight">
                {movements.slice(0, 20).map((movement) => (
                  <li key={movement.id}>
                    <div>
                      <span className="title">{movement.ingredient?.name ?? movement.finishedGood?.name ?? "—"}</span>
                      <div className="muted">
                        {shortDate(movement.occurredAt)} · {label(movement.kind)}
                      </div>
                    </div>
                    <span className="numeric">
                      {Number(movement.quantity)} {movement.unit}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      </div>
    </AppShell>
  );
}
